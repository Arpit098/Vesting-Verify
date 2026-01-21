import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { Vesting } from "../target/types/vesting";
import * as spl from "@solana/spl-token";
import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import fs from 'fs';

async function main() {
  // Configure the client to use the devnet cluster.
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  // const program = anchor.workspace.Test as Program<Vesting>;
  // Manual load to avoid workspace issues
  const idl = JSON.parse(fs.readFileSync("./target/idl/vesting.json", "utf8"));
  // Force the correct address
  idl.address = "CBGWEmYGPC2VudhvMHQU1QVCNWtKUpj1nroUi7diSKBy"; 
  const program = new Program(idl, provider);

  // 1. Setup Token and Accounts
  const owner = provider.wallet;
  // Generate a random beneficiary for this demo
  const beneficiary = Keypair.generate();
  
  // Create a Mint
  const mint = await spl.createMint(
    provider.connection,
    (owner as any).payer,
    owner.publicKey,
    null,
    6 
  );

  // Mint tokens to owner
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
    10000_000000 // 10,000 tokens
  );

  // 2. Initialize Vesting Account
  const companyName = "MarketingDemo_" + Math.floor(Math.random() * 1000);
  const [vestingAccountPda] = PublicKey.findProgramAddressSync(
    [Buffer.from(companyName)],
    program.programId
  );
  
  // const [treasuryTokenAccount] = PublicKey.findProgramAddressSync(
  //   [Buffer.from("vesting_treasury"), Buffer.from(companyName)],
  //   program.programId
  // );
  const treasuryTokenAccount = await spl.getAssociatedTokenAddress(
      mint,
      vestingAccountPda,
      true, // allowOwnerOffCurve = true (because owner is a PDA)
      spl.TOKEN_PROGRAM_ID,
      spl.ASSOCIATED_TOKEN_PROGRAM_ID
  );

  console.log(`Creating Vesting Account for '${companyName}'...`);
  await program.methods
    .createVestingAccount(companyName)
    .accounts({
      signer: owner.publicKey,
      mint: mint,
      // ownerTokenAccount not needed for init
      vestingAccount: vestingAccountPda,
      treasuryTokenAccount: treasuryTokenAccount,
      systemProgram: SystemProgram.programId,
      tokenProgram: spl.TOKEN_PROGRAM_ID,
      associatedTokenProgram: spl.ASSOCIATED_TOKEN_PROGRAM_ID,
    } as any)
    .rpc();

  // 3. Create Reserve (The Lock)
  // Lock 1000 tokens with a 2-month cliff
  const [reservePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("reserve"), vestingAccountPda.toBuffer()],
    program.programId
  );

  const now = Math.floor(Date.now() / 1000);
  const start = new anchor.BN(now);
  const end = new anchor.BN(now + 31536000); // 1 year
  const amount = new anchor.BN(1000_000000); // 1000 tokens
  const cliffSeconds = 60 * 24 * 60 * 60; // 60 days (2 months approx)
  const monthlyClaim = new anchor.BN(100_000000); // 100 tokens

  console.log("Creating Reserve (Locking Tokens)...");
  const signature = await program.methods
    .createReserve(
        start,
        end,
        amount,
        new anchor.BN(cliffSeconds),
        monthlyClaim
    )
    .accounts({
      // owner: inferred
      beneficiary: beneficiary.publicKey,
      ownerTokenAccount: ownerTokenAccount,
      vestingAccount: vestingAccountPda,
      reserveAccount: reservePda,
      treasuryTokenAccount: treasuryTokenAccount, 
      mint: mint,
      tokenProgram: spl.TOKEN_PROGRAM_ID,
    } as any)
    .rpc();

  console.log("\nSuccess! Tokens Locked.");
  console.log("---------------------------------------------------");
  console.log("Transaction Signature:", signature);
  console.log("Reserve Account (The Proof):", reservePda.toString());
  console.log("Beneficiary:", beneficiary.publicKey.toString());
  console.log("---------------------------------------------------");
  console.log("\n>>> SHARE THIS LINK WITH PEERS <<<");
  console.log(`https://solscan.io/account/${reservePda.toString()}?cluster=devnet`);
  console.log("\nTell them to look at the 'Anchor Data' tab.");
  console.log(`They will see 'cliff_time: 5184000' (60 days)`);
}

main().then(() => console.log("Done"), (err) => console.log(err));
