import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import fs from 'fs';

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  // Load IDL and Program
  // We use the deployed program ID from previous steps
  const idl = JSON.parse(fs.readFileSync("./target/idl/vesting.json", "utf8"));
  idl.address = "CBGWEmYGPC2VudhvMHQU1QVCNWtKUpj1nroUi7diSKBy"; 
  const program = new Program(idl, provider);
  const owner = provider.wallet;

  console.log("🚀 Starting LIVE DEMO PROOF script...");
  console.log("------------------------------------------");

  // 1. Setup Mint and Owner Token Account (One time setup)
  const mint = await spl.createMint(
    provider.connection,
    (owner as any).payer,
    owner.publicKey,
    null,
    6 
  );
  const ownerTokenAccount = await spl.createAssociatedTokenAccount(
    provider.connection,
    (owner as any).payer,
    mint,
    owner.publicKey
  );
  await spl.mintTo(
    provider.connection,
    (owner as any).payer,
    mint,
    ownerTokenAccount,
    owner.publicKey,
    100000_000000 
  );

  // Helper to create a reserve setup
  async function runScenario(scenarioName: string, backdateSeconds: number) {
    console.log(`\nTesting Scenario: ${scenarioName}`);
    
    // Unique names for this run
    const companyName = "Demo_" + Math.floor(Math.random() * 10000);
    const beneficiary = Keypair.generate();

    // PDAs
    const [vestingAccountPda] = PublicKey.findProgramAddressSync(
        [Buffer.from(companyName)],
        program.programId
    );
    const [reservePda] = PublicKey.findProgramAddressSync(
        [Buffer.from("reserve"), vestingAccountPda.toBuffer()],
        program.programId
    );
    const treasuryTokenAccount = await spl.getAssociatedTokenAddress(
        mint,
        vestingAccountPda,
        true,
        spl.TOKEN_PROGRAM_ID,
        spl.ASSOCIATED_TOKEN_PROGRAM_ID
    );
    const beneficiaryTokenAccount = await spl.getAssociatedTokenAddress(
        mint,
        beneficiary.publicKey,
        false,
        spl.TOKEN_PROGRAM_ID,
        spl.ASSOCIATED_TOKEN_PROGRAM_ID
    );

    // Create Vesting Account
    await program.methods
        .createVestingAccount(companyName)
        .accounts({
            signer: owner.publicKey,
            mint: mint,
            vestingAccount: vestingAccountPda,
            treasuryTokenAccount: treasuryTokenAccount,
            systemProgram: SystemProgram.programId,
            tokenProgram: spl.TOKEN_PROGRAM_ID,
            associatedTokenProgram: spl.ASSOCIATED_TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

    // Data for Reserve
    // Start Time: Now - backdateSeconds (Simulating time travel by backdating start)
    const now = Math.floor(Date.now() / 1000);
    const start = new anchor.BN(now - backdateSeconds); 
    const end = new anchor.BN(now + 31536000); // +1 year
    const amount = new anchor.BN(1000_000000); 
    const cliffSeconds = 2592000; // 30 Days (1 Month Cliff)
    const monthlyClaim = new anchor.BN(100_000000); // 100 Tokens/mo

    console.log(`Creating Reserve... (Start Time: ${start.toString()}, Backdated by ${backdateSeconds}s)`);
    await program.methods
        .createReserve(
            start,
            end,
            amount,
            new anchor.BN(cliffSeconds),
            monthlyClaim
        )
        .accounts({
            // owner inferred
            beneficiary: beneficiary.publicKey,
            ownerTokenAccount: ownerTokenAccount,
            vestingAccount: vestingAccountPda,
            reserveAccount: reservePda,
            treasuryTokenAccount: treasuryTokenAccount,
            mint: mint,
            tokenProgram: spl.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

    // Init Beneficiary ATA for claiming
    await spl.createAssociatedTokenAccount(
        provider.connection,
        (owner as any).payer,
        mint,
        beneficiary.publicKey
    );

    console.log("Attempting to CLAIM tokens...");
    try {
        const signature = await program.methods
            .claimTokens(companyName)
            .accounts({
                beneficiary: beneficiary.publicKey,
                reserveAccount: reservePda,
                vestingAccount: vestingAccountPda,
                mint: mint,
                treasuryTokenAccount: treasuryTokenAccount,
                beneficiaryTokenAccount: beneficiaryTokenAccount,
                tokenProgram: spl.TOKEN_PROGRAM_ID,
                associatedTokenProgram: spl.ASSOCIATED_TOKEN_PROGRAM_ID,
                systemProgram: SystemProgram.programId,
            })
            .signers([beneficiary])
            .rpc();
        
        console.log("✅ CLAIM SUCCESS!");
        console.log(`Tx Signature: https://solscan.io/tx/${signature}?cluster=devnet`);
        return { success: true, sig: signature };
    } catch (e: any) {
        console.log(`❌ CLAIM FAILED (Expected for Lock Scenario)`);
        // Extract signature if available in simulation logs, mostly usually hidden in error object
        if (e.logs) {
             console.log("Logs:", e.logs);
        }
        console.log("Error Message:", e.message);
        return { success: false, error: e };
    }
  }

  // SCENARIO 1: THE LOCK (Start = Now)
  // Cliff is 30 days. We are at Day 0. Should FAIL.
  console.log("\n==================================================");
  console.log("SCENARIO 1: PROVING THE LOCK (Cliff Active)");
  console.log("==================================================");
  await runScenario("The Lock", 0);

  // SCENARIO 2: THE CLAIM (Start = Now - 35 days)
  // Cliff is 30 days. We backdate start by 35 days. We are at Day 35. 
  // Should SUCCEED (1 month vested).
  console.log("\n==================================================");
  console.log("SCENARIO 2: PROVING THE VEST (Cliff Passed)");
  console.log("==================================================");
  await runScenario("The Vest", 35 * 24 * 60 * 60);

}

main().then(() => console.log("Demo Complete"), (err) => console.log(err));
