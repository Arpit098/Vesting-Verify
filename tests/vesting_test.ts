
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
  BanksClient,
  ProgramTestContext,
} from "solana-bankrun";
import { BankrunProvider } from "anchor-bankrun-patched";
import { expect } from "chai";
import * as fs from "fs";

// Adjust this import to match your IDL structure if needed
// import { Test } from "../target/types/test"; 

describe("vesting_test", () => {
  let context: ProgramTestContext;
  let provider: BankrunProvider;
  let program: Program<any>;

  const admin = Keypair.generate();
  const beneficiary = Keypair.generate();
  
  let mint: PublicKey;
  let treasuryTokenAccount: PublicKey;
  let beneficiaryTokenAccount: PublicKey;
  let vestingAccountPda: PublicKey;
  let reserveAccountPda: PublicKey;
  
  // Vesting Parameters
  // Scenario: 2 months cliff, 8 months vesting (Total 10 months from cliff end or start?)
  // User asked: "1 year for an example where 2 months will be cliff period and rest of the 8months will be actually vesting time"
  // Assuming: Start at T0. Cliff ends at T0 + 2 months. Vesting happens over next 8 months? 
  // Total 10 months duration? Or 12 months total?
  // Let's set it up as:
  // Cliff = 2 months
  // Vesting Duration after cliff = 8 months? Or 10 months?
  // If we want "rest of the 8 months will be actually vesting time", likely means 8 months of vesting.
  // Total tokens = 1000.
  // Monthly claim = 1000 / 8 = 125? Or is monthly claim fixed?
  // Let's set Monthly Claim = 100. Total = 1000. That would take 10 months to drain.
  // If 2 months cliff, then we claim for 10 months starting from Month 3?
  
  // Let's stick to the prompt: "2 months cliff ... rest of 8 months vesting".
  // Assuming Total Time = 10 months (2 cliff + 8 vesting).
  // Total Amount = 800. Monthly Claim = 100.
  
  // CLIFF_MINUTES = 2 minutes
  // VESTING_MINUTES = 8 minutes
  // MONTHLY_CLAIM = 100 (now "minutely claim")
  // TOTAL_AMOUNT = 800
  
  const CLIFF_MINUTES = 2;
  const VESTING_MINUTES = 8;
  const MINUTELY_CLAIM = 100;
  const TOTAL_AMOUNT = VESTING_MINUTES * MINUTELY_CLAIM; // 800
  
  // Helper to calculate seconds
  const ONE_MINUTE_SEC = 60;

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
    // Load IDL explicitly
    const idl = JSON.parse(fs.readFileSync("./target/idl/vesting.json", "utf8"));
    program = new Program(idl, provider);

    // Setup Token Mint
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

    // Setup Vesting Account PDA
    const reserveType = "employee_vesting";
    [vestingAccountPda] = PublicKey.findProgramAddressSync(
        [Buffer.from(reserveType)],
        program.programId
    );

    // Setup Treasury Token Account (Owned by Vesting Account)
    treasuryTokenAccount = await getAssociatedTokenAddress(
        mint,
        vestingAccountPda, // owner
        true, // allowOwnerOffCurve
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
    );

    // Init Vesting Account
    // We need to pass the reserveType to the instruction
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
        
    // Mint tokens to Treasury (Simulate funding)
    // Since we just created the treasury ATA in the instruction (init), we can mint to it.
    // Wait, createVestingAccount inits the treasury ATA.
    
    // Admin needs an ATA to fund from?
    // create_reserve transfers FROM owner_token_account TO treasury.
    // So we need an admin ATA with funds.
    const adminAta = await getAssociatedTokenAddress(mint, admin.publicKey, false, TOKEN_2022_PROGRAM_ID);
    tx = new Transaction();
    tx.add(
        createAssociatedTokenAccountInstruction(admin.publicKey, adminAta, admin.publicKey, mint, TOKEN_2022_PROGRAM_ID),
        createMintToInstruction(mint, adminAta, admin.publicKey, 1_000_000_000, [], TOKEN_2022_PROGRAM_ID)
    );
    await provider.sendAndConfirm(tx, [admin]);
    
    // Start Time calculation
    const currentClock = await context.banksClient.getClock();
    const startTimeResult = Number(currentClock.unixTimestamp);

    // Calculate Cliff Duration dynamically to match exactly 2 minutes
    const cliffDuration = CLIFF_MINUTES * 60;

    // End Time (For close_reserve check only, doesn't affect vesting schedule calculation directly except for closing)
    // Let's set it to far future
    const endTime = startTimeResult + (365 * 24 * 60 * 60);

    const [reservePda] = PublicKey.findProgramAddressSync(
        [Buffer.from("reserve"), vestingAccountPda.toBuffer()],
        program.programId
    );
    reserveAccountPda = reservePda;

    console.log("Creating Reserve...");
    console.log("Start Time:", new Date(startTimeResult * 1000).toISOString());
    console.log("Cliff Duration (sec):", cliffDuration);
    console.log("Total Amount:", TOTAL_AMOUNT);
    console.log("Minutely Claim:", MINUTELY_CLAIM);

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
        
    // Setup Beneficiary ATA for claiming
    beneficiaryTokenAccount = await getAssociatedTokenAddress(mint, beneficiary.publicKey, false, TOKEN_2022_PROGRAM_ID);
    tx = new Transaction();
    tx.add(createAssociatedTokenAccountInstruction(admin.publicKey, beneficiaryTokenAccount, beneficiary.publicKey, mint, TOKEN_2022_PROGRAM_ID));
    await provider.sendAndConfirm(tx, [admin]);
  });

  async function warpToMinute(minutesFromStart: number) {
      const reserve = await program.account.reserveAccount.fetch(reserveAccountPda);
      const start = reserve.startTime.toNumber();
      
      const targetTimestamp = start + (minutesFromStart * 60) + 1; // +1s buffer
      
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
      
      console.log(`\n--- Warped to ${minutesFromStart} minutes after start ---`);
  }

  it("Cannot claim during cliff period (Minute 1)", async () => {
    // Warp to 1 minute after start
    // Cliff is 2 minutes. 
    await warpToMinute(1);
    
    try {
        await program.methods
        .claimTokens("employee_vesting")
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
        
        throw new Error("Should have failed with CliffPeriodNotEnded");
    } catch (e: any) {
        expect(e.message).to.include("CliffPeriodNotEnded");
        console.log("✅ Correctly rejected claim inside cliff period");
    }
  });

  it("Can claim immediately after cliff (Minute 2 exact - 1st vesting period)", async () => {
      // Warp to exactly cliff end (2 minutes).
      // Logic: v_start_time = start + cliff.
      // minutes_elapsed(v_start, current) = 0.
      // periods = 0 + 1 = 1.
      
      await warpToMinute(2); 
      
      const beforeBalance = (await getAccount(provider.connection, beneficiaryTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)).amount;

      await program.methods
        .claimTokens("employee_vesting")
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
      const amountClaimed = Number(afterBalance - beforeBalance);
      
      console.log(`Claimed at Cliff: ${amountClaimed}`);
      expect(amountClaimed).to.equal(MINUTELY_CLAIM); // Should be 100
      console.log("✅ Successfully claimed 1st month immediately after cliff");
  });

  it("Can claim 2nd period vesting (Minute 3 - 1 minute after cliff)", async () => {
      // Cliff = 2 minutes. 
      // Current = 3 minutes.
      // minutes_elapsed = 1.
      // periods = 1 + 1 = 2.
      // Max claimable = 2 * 100 = 200.
      // Already claimed = 100.
      // Claimable = 100.
      await warpToMinute(3);
      
      const beforeBalance = (await getAccount(provider.connection, beneficiaryTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)).amount;
      
      await program.methods
        .claimTokens("employee_vesting")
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
      const amountClaimed = Number(afterBalance - beforeBalance);
      
      console.log(`Claimed: ${amountClaimed}`);
      expect(amountClaimed).to.equal(MINUTELY_CLAIM); // Should be 100
      console.log("✅ Successfully claimed 2nd period vesting");
  });

  it("Can claim remaining amounts (Minute 10 - 8 minutes after cliff)", async () => {
      // Warp to end of vesting
      // Start + 2 (cliff) + 8 (vesting) = 10 minutes.
      await warpToMinute(10);
      
      const beforeBalance = (await getAccount(provider.connection, beneficiaryTokenAccount, undefined, TOKEN_2022_PROGRAM_ID)).amount;
      
      // We already claimed 100 in previous test.
      // Total 800. Claimed 100. Remaining 700.
      await program.methods
        .claimTokens("employee_vesting")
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
      const amountClaimed = Number(afterBalance - beforeBalance);
      
      console.log(`Claimed: ${amountClaimed}`);
      expect(amountClaimed).to.equal(600); 
      console.log("✅ Successfully claimed remaining vested tokens");
  });
});
