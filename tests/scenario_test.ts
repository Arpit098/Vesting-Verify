
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createInitializeMintInstruction,
  MINT_SIZE,
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAccount,
} from "@solana/spl-token";
import { BN } from "bn.js";
import {
  startAnchor,
  Clock,
} from "solana-bankrun";
import { BankrunProvider } from "anchor-bankrun-patched";
import { expect } from "chai";
import * as fs from "fs";

describe("scenario_test", () => {
  let context: any;
  let provider: BankrunProvider;
  let program: Program<any>;

  const admin = Keypair.generate();
  const beneficiary = Keypair.generate();
  
  let mint: PublicKey;
  let treasuryTokenAccount: PublicKey;
  let beneficiaryTokenAccount: PublicKey;
  let vestingAccountPda: PublicKey;
  let reserveAccountPda: PublicKey;
  
  // User Scenario Parameters
  // Cliff: 3 minutes
  // Total Tokens: 45
  // Monthly (Minutely) Claim: 5
  // Implied Vesting Duration: 45 / 5 = 9 minutes.
  // Total Duration: Cliff (3) + Vesting (9) = 12 minutes.
  
  const CLIFF_MINUTES = 3;
  const VESTING_MINUTES = 9; // 9 periods of claim
  const MINUTELY_CLAIM = 5;
  const TOTAL_AMOUNT = 45;
  
  before(async () => {
    context = await startAnchor(
        ".",
        [{ name: "test", programId: new PublicKey("31ZbNs6YWP41TJdm6creCP1dNiqDexhAC4Vn6i7wrVe3") }],
        [
            {
                address: admin.publicKey,
                info: {
                    lamports: 10_000_000_000,
                    data: Buffer.alloc(0),
                    owner: SystemProgram.programId,
                    executable: false
                }
            },
            {
                address: beneficiary.publicKey,
                info: {
                    lamports: 10_000_000_000,
                    data: Buffer.alloc(0),
                    owner: SystemProgram.programId,
                    executable: false
                }
            }
        ]
    );

    provider = new BankrunProvider(context);
    anchor.setProvider(provider);
    const idl = JSON.parse(fs.readFileSync("./target/idl/vesting.json", "utf8"));
    program = new Program(idl, provider);

    const mintKeypair = Keypair.generate();
    mint = mintKeypair.publicKey;
    const mintRent = await provider.connection.getMinimumBalanceForRentExemption(MINT_SIZE);

    let tx = new Transaction();
    tx.add(
      SystemProgram.createAccount({
        fromPubkey: admin.publicKey,
        newAccountPubkey: mint,
        space: MINT_SIZE,
        lamports: mintRent,
        programId: TOKEN_2022_PROGRAM_ID,
      }),
      createInitializeMintInstruction(mint, 6, admin.publicKey, null, TOKEN_2022_PROGRAM_ID)
    );
    await provider.sendAndConfirm(tx, [admin, mintKeypair]);

    const reserveType = "scenario_vesting";
    [vestingAccountPda] = PublicKey.findProgramAddressSync(
        [Buffer.from(reserveType)],
        program.programId
    );

    treasuryTokenAccount = await getAssociatedTokenAddress(
        mint,
        vestingAccountPda,
        true,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
    );

    await program.methods
        .createVestingAccount(reserveType)
        .accounts({
            signer: admin.publicKey,
            vestingAccount: vestingAccountPda,
            mint: mint,
            treasuryTokenAccount: treasuryTokenAccount,
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
            associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID
        })
        .signers([admin])
        .rpc();
        
    const adminAta = await getAssociatedTokenAddress(mint, admin.publicKey, false, TOKEN_2022_PROGRAM_ID);
    tx = new Transaction();
    tx.add(
        createAssociatedTokenAccountInstruction(admin.publicKey, adminAta, admin.publicKey, mint, TOKEN_2022_PROGRAM_ID),
        createMintToInstruction(mint, adminAta, admin.publicKey, 1_000_000_000, [], TOKEN_2022_PROGRAM_ID)
    );
    await provider.sendAndConfirm(tx, [admin]);
    
    const currentClock = await context.banksClient.getClock();
    const startTimeResult = Number(currentClock.unixTimestamp);

    const cliffDuration = CLIFF_MINUTES * 60;
    const endTime = startTimeResult + ((CLIFF_MINUTES + VESTING_MINUTES) * 60);

    const [reservePda] = PublicKey.findProgramAddressSync(
        [Buffer.from("reserve"), vestingAccountPda.toBuffer()],
        program.programId
    );
    reserveAccountPda = reservePda;

    console.log(`\nSetup: Start=${startTimeResult}, CliffDuration=${cliffDuration}s`);

    await program.methods
        .createReserve(
            new BN(startTimeResult),
            new BN(endTime),
            new BN(TOTAL_AMOUNT),
            new BN(cliffDuration),
            new BN(MINUTELY_CLAIM)
        )
        .accounts({
            owner: admin.publicKey,
            beneficiary: beneficiary.publicKey,
            ownerTokenAccount: adminAta,
            vestingAccount: vestingAccountPda,
            reserveAccount: reserveAccountPda,
            treasuryTokenAccount: treasuryTokenAccount,
            mint: mint,
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId
        })
        .signers([admin])
        .rpc();
        
    beneficiaryTokenAccount = await getAssociatedTokenAddress(mint, beneficiary.publicKey, false, TOKEN_2022_PROGRAM_ID);
    tx = new Transaction();
    tx.add(createAssociatedTokenAccountInstruction(admin.publicKey, beneficiaryTokenAccount, beneficiary.publicKey, mint, TOKEN_2022_PROGRAM_ID));
    await provider.sendAndConfirm(tx, [admin]);
  });

  async function warpToMinute(minutesFromStart: number) {
      const reserve = await program.account.reserveAccount.fetch(reserveAccountPda);
      const start = reserve.startTime.toNumber();
      // Warp to Start + X minutes + 1 second
      const targetTimestamp = start + (minutesFromStart * 60) + 1;
      
      const currentClock = await context.banksClient.getClock();
      context.setClock(
          new Clock(
              currentClock.slot,
              currentClock.epochStartTimestamp,
              currentClock.epoch,
              currentClock.leaderScheduleEpoch,
              BigInt(targetTimestamp)
          )
      );
      console.log(`\n--- Warped to T+${minutesFromStart} minutes ---`);
  }

  async function claimAndExpect(expectedAmount: number) {
      const beforeBalance = (await getAccount(provider.connection, beneficiaryTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)).amount;
      
      try {
        await program.methods
            .claimTokens("scenario_vesting")
            .accounts({
                beneficiary: beneficiary.publicKey,
                reserveAccount: reserveAccountPda,
                vestingAccount: vestingAccountPda,
                mint: mint,
                treasuryTokenAccount: treasuryTokenAccount,
                beneficiaryTokenAccount: beneficiaryTokenAccount,
                tokenProgram: TOKEN_2022_PROGRAM_ID,
                associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
                systemProgram: SystemProgram.programId
            })
            .signers([beneficiary])
            .rpc();
            
          const afterBalance = (await getAccount(provider.connection, beneficiaryTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)).amount;
          const claimed = Number(afterBalance - beforeBalance);
          console.log(`Claimed: ${claimed}`);
          expect(claimed).to.equal(expectedAmount);
      } catch (e: any) {
          if (expectedAmount === 0) {
              console.log("Expected zero/fail, got error:", e.message);
          } else {
              throw e;
          }
      }
  }

  it("Check Claim at Cliff End (T+3 minutes)", async () => {
      // "provide me with 5 tokens when 3rd minute end"
      // End of 3rd minute is T+3.
      await warpToMinute(3);
      await claimAndExpect(5);
      console.log("✅ Verified: 5 tokens claimed at T+3 (Cliff End)");
  });

  it("Check Claim at Start of 12th Minute (T+11 minutes)", async () => {
      // "last claim on the starting of 12th minute"
      // Start of 1st min: T+0
      // ...
      // Start of 12th min: T+11.
      // We already claimed 5 at T+3.
      // Remaining claims:
      // T4, T5, T6, T7, T8, T9, T10, T11.
      // 8 periods * 5 = 40.
      // + 5 already claimed = 45 total.
      
      await warpToMinute(11);
      
      // We expect to claim the REST (40 tokens).
      // Or if the user meant "do valid claims monthly", we claim all accumulated.
      await claimAndExpect(40);
      console.log("✅ Verified: Remaining 40 claimed at T+11 (Start of 12th Minute)");
      
      // Check total withdrawn
      const reserve = await program.account.reserveAccount.fetch(reserveAccountPda);
      console.log(`Total Withdrawn: ${reserve.amountWithdrawn.toString()}`);
      expect(reserve.amountWithdrawn.toNumber()).to.equal(45);
  });
});
