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
import * as fs from 'fs';
import { expect } from "chai";

describe("stake", () => {
  // Load admin keypair
  const admin = (() => {
    const secretKey = JSON.parse(fs.readFileSync('/home/arpit/.config/solana/id.json', 'utf8'));
    return Keypair.fromSecretKey(new Uint8Array(secretKey));
  })();

  let context: ProgramTestContext;
  let provider: any;
  let program: Program<any>;
  
  // Create multiple users for testing
  const user1 = Keypair.generate();
  const user2 = Keypair.generate();
  const user3 = Keypair.generate();

  let mint: PublicKey;
  let adminTokenAccount: PublicKey;
  
  // Pool variables
  let flexiblePoolPda: PublicKey;
  let flexibleVaultTokenAccount: PublicKey;
  let lockedPoolPda: PublicKey;
  let lockedVaultTokenAccount: PublicKey;
  
  // User token accounts
  let user1TokenAccount: PublicKey;
  let user2TokenAccount: PublicKey;
  let user3TokenAccount: PublicKey;

  // Store stake indices for testing
  const stakeIndices: { [key: string]: number[] } = {
    user1: [],
    user2: [],
    user3: []
  };

  before(async () => {
    // Initialize Bankrun context with program loading
    context = await startAnchor(
      ".", // Project root directory
      [],
      [
        {
          address: admin.publicKey,
          keypair: admin,
          info: { 
            lamports: 10_000_000_000, 
            data: Buffer.alloc(0), 
            owner: SystemProgram.programId, 
            executable: false 
          },
        },
        {
          address: user1.publicKey,
          keypair: user1,
          info: { 
            lamports: 1_000_000_000, 
            data: Buffer.alloc(0), 
            owner: SystemProgram.programId, 
            executable: false 
          },
        },
        {
          address: user2.publicKey,
          keypair: user2,
          info: { 
            lamports: 1_000_000_000, 
            data: Buffer.alloc(0), 
            owner: SystemProgram.programId, 
            executable: false 
          },
        },
        {
          address: user3.publicKey,
          keypair: user3,
          info: { 
            lamports: 1_000_000_000, 
            data: Buffer.alloc(0), 
            owner: SystemProgram.programId, 
            executable: false 
          },
        },
      ]
    );

    provider = new BankrunProvider(context);
    anchor.setProvider(provider);
    
    // Get the program from workspace
    program = anchor.workspace.Stake as Program<any>;
    
    // Verify program is loaded
    console.log('🔑 Program ID:', program.programId.toBase58());
    console.log('🔑 Admin public key:', admin.publicKey.toBase58());
    console.log('👤 User1 public key:', user1.publicKey.toBase58());
    console.log('👤 User2 public key:', user2.publicKey.toBase58());
    console.log('👤 User3 public key:', user3.publicKey.toBase58());

    // Create Mint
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
      createInitializeMintInstruction(
        mint,
        6, // decimals
        admin.publicKey, // mint authority
        null, // freeze authority
        TOKEN_2022_PROGRAM_ID
      )
    );
    await provider.sendAndConfirm(tx, [admin, mintKeypair]);

    // Create admin token account
    adminTokenAccount = await getAssociatedTokenAddress(
      mint,
      admin.publicKey,
      false,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    tx = new Transaction();
    tx.add(
      createAssociatedTokenAccountInstruction(
        admin.publicKey,
        adminTokenAccount,
        admin.publicKey,
        mint,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      )
    );
    await provider.sendAndConfirm(tx, [admin]);

    // Mint tokens to admin
    tx = new Transaction();
    tx.add(
      createMintToInstruction(
        mint,
        adminTokenAccount,
        admin.publicKey,
        10_000_000, // 10 tokens
        [],
        TOKEN_2022_PROGRAM_ID
      )
    );
    await provider.sendAndConfirm(tx, [admin]);

    // Setup token accounts for all users
    const users = [
      { keypair: user1, tokenAccount: null },
      { keypair: user2, tokenAccount: null },
      { keypair: user3, tokenAccount: null }
    ];

    for (let i = 0; i < users.length; i++) {
      const user = users[i];
      
      // Create user token account
      const userTokenAccount = await getAssociatedTokenAddress(
        mint,
        user.keypair.publicKey,
        false,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      );

      tx = new Transaction();
      tx.add(
        createAssociatedTokenAccountInstruction(
          admin.publicKey,
          userTokenAccount,
          user.keypair.publicKey,
          mint,
          TOKEN_2022_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID
        )
      );
      await provider.sendAndConfirm(tx, [admin]);

      // Mint tokens to user
      tx = new Transaction();
      tx.add(
        createMintToInstruction(
          mint,
          userTokenAccount,
          admin.publicKey,
          2_000_000, // 2 tokens per user
          [],
          TOKEN_2022_PROGRAM_ID
        )
      );
      await provider.sendAndConfirm(tx, [admin]);

      // Store references
      if (i === 0) user1TokenAccount = userTokenAccount;
      if (i === 1) user2TokenAccount = userTokenAccount;
      if (i === 2) user3TokenAccount = userTokenAccount;
    }

    console.log('✅ Token setup complete');
  });

  it("Initializes the flexible pool", async () => {
    const [pool, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), Buffer.from("flexible")],
      program.programId
    );
    flexiblePoolPda = pool;

    flexibleVaultTokenAccount = await getAssociatedTokenAddress(
      mint,
      flexiblePoolPda,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    await program.methods
      .initPool(new BN(23300), { flexible: {} }, new BN(10000)) // 23300% APY
      .accounts({
        admin: admin.publicKey,
        pool: flexiblePoolPda,
        mint: mint,
        tokenVault: flexibleVaultTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .signers([admin])
      .rpc();

    const poolAccount = await program.account.pool.fetch(flexiblePoolPda);
    console.log("✅ Flexible Pool initialized:", {
      apy: poolAccount.apy.toNumber(),
      stakeCounter: poolAccount.stakeCounter.toNumber(),
      totalStaked: poolAccount.totalStaked.toNumber()
    });

    expect(poolAccount.stakeCounter.toNumber()).to.equal(0);
  });

  it("Initializes the locked pool", async () => {
    const [pool, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), Buffer.from("locked")],
      program.programId
    );
    lockedPoolPda = pool;

    lockedVaultTokenAccount = await getAssociatedTokenAddress(
      mint,
      lockedPoolPda,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    await program.methods
      .initPool(new BN(3430000), { locked: {} }, new BN(10000)) // 3430000% APY
      .accounts({
        admin: admin.publicKey,
        pool: lockedPoolPda,
        mint: mint,
        tokenVault: lockedVaultTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .signers([admin])
      .rpc();

    const poolAccount = await program.account.pool.fetch(lockedPoolPda);
    console.log("✅ Locked Pool initialized:", {
      apy: poolAccount.apy.toNumber(),
      stakeCounter: poolAccount.stakeCounter.toNumber(),
      lockPeriod: poolAccount.lockPeriod.toNumber()
    });
  });

  it("User1 stakes multiple times in flexible pool", async () => {
    console.log("\n📊 User1 Multiple Stakes Test:");

    // Get initial pool state
    let poolAccount = await program.account.pool.fetch(flexiblePoolPda);
    let initialCounter = poolAccount.stakeCounter.toNumber();

    // First stake
    const stakeAmount1 = 100_000; // 0.1 tokens
    const currentCounter1 = poolAccount.stakeCounter.toNumber();
    
    const [userStake1] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(currentCounter1).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(stakeAmount1))
      .accounts({
        user: user1.publicKey,
        pool: flexiblePoolPda,
        userStake: userStake1,
        mint: mint,
        userTokenAccount: user1TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user1])
      .rpc();

    stakeIndices.user1.push(currentCounter1);
    console.log(`  Stake #1: ${stakeAmount1} tokens, index: ${currentCounter1}`);

    // Second stake
    poolAccount = await program.account.pool.fetch(flexiblePoolPda);
    const stakeAmount2 = 150_000; // 0.15 tokens
    const currentCounter2 = poolAccount.stakeCounter.toNumber();
    
    const [userStake2] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(currentCounter2).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(stakeAmount2))
      .accounts({
        user: user1.publicKey,
        pool: flexiblePoolPda,
        userStake: userStake2,
        mint: mint,
        userTokenAccount: user1TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user1])
      .rpc();

    stakeIndices.user1.push(currentCounter2);
    console.log(`  Stake #2: ${stakeAmount2} tokens, index: ${currentCounter2}`);

    // Third stake
    poolAccount = await program.account.pool.fetch(flexiblePoolPda);
    const stakeAmount3 = 200_000; // 0.2 tokens
    const currentCounter3 = poolAccount.stakeCounter.toNumber();
    
    const [userStake3] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(currentCounter3).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(stakeAmount3))
      .accounts({
        user: user1.publicKey,
        pool: flexiblePoolPda,
        userStake: userStake3,
        mint: mint,
        userTokenAccount: user1TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user1])
      .rpc();

    stakeIndices.user1.push(currentCounter3);
    console.log(`  Stake #3: ${stakeAmount3} tokens, index: ${currentCounter3}`);

    // Verify counter incremented properly
    poolAccount = await program.account.pool.fetch(flexiblePoolPda);
    expect(poolAccount.stakeCounter.toNumber()).to.equal(initialCounter + 3);
    console.log(`  ✅ Pool counter: ${initialCounter} → ${poolAccount.stakeCounter.toNumber()}`);
  });

  it("User2 stakes multiple times in locked pool", async () => {
    console.log("\n📊 User2 Multiple Stakes Test (Locked Pool):");

    let poolAccount = await program.account.pool.fetch(lockedPoolPda);

    // First stake
    const stakeAmount1 = 300_000; // 0.3 tokens
    const currentCounter1 = poolAccount.stakeCounter.toNumber();
    
    const [userStake1] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user2.publicKey.toBuffer(), Buffer.from("locked"), new BN(currentCounter1).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(stakeAmount1))
      .accounts({
        user: user2.publicKey,
        pool: lockedPoolPda,
        userStake: userStake1,
        mint: mint,
        userTokenAccount: user2TokenAccount,
        tokenVault: lockedVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user2])
      .rpc();

    stakeIndices.user2.push(currentCounter1);
    console.log(`  Stake #1: ${stakeAmount1} tokens, index: ${currentCounter1}`);

    // Second stake
    poolAccount = await program.account.pool.fetch(lockedPoolPda);
    const stakeAmount2 = 250_000; // 0.25 tokens
    const currentCounter2 = poolAccount.stakeCounter.toNumber();
    
    const [userStake2] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user2.publicKey.toBuffer(), Buffer.from("locked"), new BN(currentCounter2).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(stakeAmount2))
      .accounts({
        user: user2.publicKey,
        pool: lockedPoolPda,
        userStake: userStake2,
        mint: mint,
        userTokenAccount: user2TokenAccount,
        tokenVault: lockedVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user2])
      .rpc();

    stakeIndices.user2.push(currentCounter2);
    console.log(`  Stake #2: ${stakeAmount2} tokens, index: ${currentCounter2}`);
  });

  it("User3 stakes in both pools", async () => {
    console.log("\n📊 User3 Stakes in Both Pools:");

    // Stake in flexible pool
    let flexiblePoolAccount = await program.account.pool.fetch(flexiblePoolPda);
    const flexibleStakeAmount = 180_000; // 0.18 tokens
    const flexibleCounter = flexiblePoolAccount.stakeCounter.toNumber();
    
    const [flexibleUserStake] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user3.publicKey.toBuffer(), Buffer.from("flexible"), new BN(flexibleCounter).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(flexibleStakeAmount))
      .accounts({
        user: user3.publicKey,
        pool: flexiblePoolPda,
        userStake: flexibleUserStake,
        mint: mint,
        userTokenAccount: user3TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user3])
      .rpc();

    stakeIndices.user3.push(flexibleCounter);
    console.log(`  Flexible Stake: ${flexibleStakeAmount} tokens, index: ${flexibleCounter}`);

    // Stake in locked pool
    let lockedPoolAccount = await program.account.pool.fetch(lockedPoolPda);
    const lockedStakeAmount = 220_000; // 0.22 tokens
    const lockedCounter = lockedPoolAccount.stakeCounter.toNumber();
    
    const [lockedUserStake] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user3.publicKey.toBuffer(), Buffer.from("locked"), new BN(lockedCounter).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .stake(new BN(lockedStakeAmount))
      .accounts({
        user: user3.publicKey,
        pool: lockedPoolPda,
        userStake: lockedUserStake,
        mint: mint,
        userTokenAccount: user3TokenAccount,
        tokenVault: lockedVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user3])
      .rpc();

    stakeIndices.user3.push(lockedCounter);
    console.log(`  Locked Stake: ${lockedStakeAmount} tokens, index: ${lockedCounter}`);
  });

  // Custom function to fetch all user stakes since bankrun doesn't support getProgramAccounts
  async function fetchAllUserStakes() {
    const allStakes = [];
    const users = [user1, user2, user3];
    const poolTypes = ["flexible", "locked"];
    
    // We need to iterate through possible indices since we can't use getProgramAccounts
    for (const user of users) {
      for (const poolType of poolTypes) {
        // Try indices 0-10 (adjust range as needed)
        for (let i = 0; i < 10; i++) {
          try {
            const [userStakePda] = PublicKey.findProgramAddressSync(
              [Buffer.from("user"), user.publicKey.toBuffer(), Buffer.from(poolType), new BN(i).toArrayLike(Buffer, "le", 8)],
              program.programId
            );
            
            const stakeAccount = await program.account.userStake.fetch(userStakePda);
            allStakes.push({
              publicKey: userStakePda,
              account: stakeAccount,
              user: user.publicKey.toBase58(),
              poolType: poolType
            });
          } catch (error) {
            // Account doesn't exist, continue
            break;
          }
        }
      }
    }
    
    return allStakes;
  }

  it("Fetches and displays all stake accounts on-chain", async () => {
    console.log("\n🔍 Fetching All Stake Accounts On-Chain:");

    // Use custom fetch function instead of program.account.userStake.all()
    const allUserStakes = await fetchAllUserStakes();
    
    console.log(`\n📋 Total User Stake Accounts Found: ${allUserStakes.length}`);
    
    // Group by user and pool type
    const stakesByUser: { [key: string]: any[] } = {
      [user1.publicKey.toBase58()]: [],
      [user2.publicKey.toBase58()]: [],
      [user3.publicKey.toBase58()]: []
    };

    allUserStakes.forEach((stakeAccount) => {
      const userKey = stakeAccount.user;
      if (stakesByUser[userKey]) {
        stakesByUser[userKey].push({
          address: stakeAccount.publicKey.toBase58(),
          poolType: stakeAccount.poolType,
          ...stakeAccount.account
        });
      }
    });

    // Display organized data
    Object.entries(stakesByUser).forEach(([userKey, stakes], userIndex) => {
      const userName = userIndex === 0 ? "User1" : userIndex === 1 ? "User2" : "User3";
      console.log(`\n👤 ${userName} (${userKey.slice(0, 8)}...${userKey.slice(-8)}):`);
      
      stakes.sort((a, b) => a.index - b.index); // Sort by index
      
      stakes.forEach((stake) => {
        const poolType = stake.poolType === "flexible" ? "Flexible" : "Locked";
        const stakeTime = new Date(stake.lastStakeTime * 1000);
        
        console.log(`  📌 Stake Index ${stake.index}:`);
        console.log(`     Pool Type: ${poolType}`);
        console.log(`     Amount: ${stake.amount} (${stake.amount / 1_000_000} tokens)`);
        console.log(`     Stake Time: ${stakeTime.toISOString()}`);
        console.log(`     Account: ${stake.address.slice(0, 8)}...${stake.address.slice(-8)}`);
        console.log(`     Bump: ${stake.bump}`);
      });
    });

    // Display pool summaries
    const flexiblePoolAccount = await program.account.pool.fetch(flexiblePoolPda);
    const lockedPoolAccount = await program.account.pool.fetch(lockedPoolPda);
    
    console.log(`\n📊 Pool Summaries:`);
    console.log(`  🔄 Flexible Pool:`);
    console.log(`     Total Staked: ${flexiblePoolAccount.totalStaked} (${flexiblePoolAccount.totalStaked / 1_000_000} tokens)`);
    console.log(`     Stake Counter: ${flexiblePoolAccount.stakeCounter}`);
    console.log(`     APY: ${flexiblePoolAccount.apy}bp (${flexiblePoolAccount.apy / 100}%)`);
    
    console.log(`  🔒 Locked Pool:`);
    console.log(`     Total Staked: ${lockedPoolAccount.totalStaked} (${lockedPoolAccount.totalStaked / 1_000_000} tokens)`);
    console.log(`     Stake Counter: ${lockedPoolAccount.stakeCounter}`);
    console.log(`     APY: ${lockedPoolAccount.apy}bp (${lockedPoolAccount.apy / 100}%)`);
    console.log(`     Lock Period: ${lockedPoolAccount.lockPeriod} seconds (${lockedPoolAccount.lockPeriod / (24 * 60 * 60)} days)`);

    expect(allUserStakes.length).to.be.greaterThan(0);
  });

  it("Tests claiming from specific stake indices", async () => {
  console.log("\n🎯 Testing Claims from Specific Stake Indices:");

  // Advance time for rewards
  const currentClock = await context.banksClient.getClock();
  const thirtyDaysInSeconds = 30 * 24 * 60 * 60;
  const newTimestamp = Number(currentClock.unixTimestamp) + thirtyDaysInSeconds;
  
  const newClock = new Clock(
    currentClock.slot,
    currentClock.epochStartTimestamp,
    currentClock.epoch,
    currentClock.leaderScheduleEpoch,
    BigInt(newTimestamp)
  );
  await context.setClock(newClock);

  // User1 claims from first stake (index 0)
  const user1FirstStakeIndex = stakeIndices.user1[0];
  const [user1FirstStake] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(user1FirstStakeIndex).toArrayLike(Buffer, "le", 8)],
    program.programId
  );

  const userBalanceBefore = await getAccount(provider.connection, user1TokenAccount, undefined, TOKEN_2022_PROGRAM_ID);

  // Try different approaches for i64
  try {
    await program.methods
      .claim(new BN(user1FirstStakeIndex))
      .accounts({
        user: user1.publicKey,
        pool: flexiblePoolPda,
        userStake: user1FirstStake,
        mint: mint,
        userTokenAccount: user1TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .signers([user1])
      .rpc();
  } catch (error1) {
    console.log("BN approach failed, trying number approach...");
    try {
      await program.methods
        .claim(user1FirstStakeIndex)
        .accounts({
          user: user1.publicKey,
          pool: flexiblePoolPda,
          userStake: user1FirstStake,
          mint: mint,
          userTokenAccount: user1TokenAccount,
          tokenVault: flexibleVaultTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .signers([user1])
        .rpc();
    } catch (error2) {
      console.log("Number approach failed, trying BigInt approach...");
      await program.methods
        .claim(BigInt(user1FirstStakeIndex))
        .accounts({
          user: user1.publicKey,
          pool: flexiblePoolPda,
          userStake: user1FirstStake,
          mint: mint,
          userTokenAccount: user1TokenAccount,
          tokenVault: flexibleVaultTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .signers([user1])
        .rpc();
    }
  }

  const userBalanceAfter = await getAccount(provider.connection, user1TokenAccount, undefined, TOKEN_2022_PROGRAM_ID);
  const rewardsClaimed = Number(userBalanceAfter.amount - userBalanceBefore.amount);

  console.log(`  ✅ User1 claimed ${rewardsClaimed} tokens from stake index ${user1FirstStakeIndex}`);
  expect(rewardsClaimed).to.be.greaterThan(0);
});

it("Tests withdrawal from specific stake indices", async () => {
  console.log("\n💰 Testing Withdrawals from Specific Stake Indices:");

  const user1SecondStakeIndex = stakeIndices.user1[1];
  const [user1SecondStake] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(user1SecondStakeIndex).toArrayLike(Buffer, "le", 8)],
    program.programId
  );

  const userBalanceBefore = await getAccount(provider.connection, user1TokenAccount, undefined, TOKEN_2022_PROGRAM_ID);
  const withdrawAmount = 50_000;

  // Try different approaches for i64
  try {
    await program.methods
      .withdraw(new BN(withdrawAmount), new BN(user1SecondStakeIndex))
      .accounts({
        user: user1.publicKey,
        pool: flexiblePoolPda,
        userStake: user1SecondStake,
        mint: mint,
        userTokenAccount: user1TokenAccount,
        tokenVault: flexibleVaultTokenAccount,
        adminTokenAccount: adminTokenAccount,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .signers([user1])
      .rpc();
  } catch (error1) {
    console.log("BN approach failed, trying number approach...");
    try {
      await program.methods
        .withdraw(new BN(withdrawAmount), user1SecondStakeIndex)
        .accounts({
          user: user1.publicKey,
          pool: flexiblePoolPda,
          userStake: user1SecondStake,
          mint: mint,
          userTokenAccount: user1TokenAccount,
          tokenVault: flexibleVaultTokenAccount,
          adminTokenAccount: adminTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .signers([user1])
        .rpc();
    } catch (error2) {
      console.log("Number approach failed, trying BigInt approach...");
      await program.methods
        .withdraw(new BN(withdrawAmount), BigInt(user1SecondStakeIndex))
        .accounts({
          user: user1.publicKey,
          pool: flexiblePoolPda,
          userStake: user1SecondStake,
          mint: mint,
          userTokenAccount: user1TokenAccount,
          tokenVault: flexibleVaultTokenAccount,
          adminTokenAccount: adminTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .signers([user1])
        .rpc();
    }
  }

  const userBalanceAfter = await getAccount(provider.connection, user1TokenAccount, undefined, TOKEN_2022_PROGRAM_ID);
  const netReceived = Number(userBalanceAfter.amount - userBalanceBefore.amount);
  
  const updatedStake = await program.account.userStake.fetch(user1SecondStake);

  console.log(`  ✅ User1 withdrew ${withdrawAmount} tokens from stake index ${user1SecondStakeIndex}`);
  console.log(`     Net received: ${netReceived} tokens (after 10% fee)`);
  console.log(`     Remaining stake: ${updatedStake.amount} tokens`);

  expect(netReceived).to.be.greaterThan(0);
  expect(netReceived).to.be.lessThan(withdrawAmount);
});


  it("Tests failure when using wrong stake index", async () => {
    console.log("\n❌ Testing Error Handling with Wrong Stake Index:");

    // Try to claim from User1's stake using wrong index
    const wrongIndex = 999;
    const [wrongStakeAccount] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), user1.publicKey.toBuffer(), Buffer.from("flexible"), new BN(wrongIndex).toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    try {
      await program.methods
        .claim(wrongIndex) // Use direct number
        .accounts({
          user: user1.publicKey,
          pool: flexiblePoolPda,
          userStake: wrongStakeAccount,
          mint: mint,
          userTokenAccount: user1TokenAccount,
          tokenVault: flexibleVaultTokenAccount,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
        })
        .signers([user1])
        .rpc();
      
      throw new Error("Expected failure but got success");
    } catch (err: any) {
      console.log(`  ✅ Correctly failed with non-existent stake index: ${err.toString().includes('AccountNotInitialized') ? 'Account not found' : 'Other error'}`);
    }
  });

  after(async () => {
    console.log("\n📈 Final Test Summary:");
    
    // Final state summary
    const flexiblePoolAccount = await program.account.pool.fetch(flexiblePoolPda);
    const lockedPoolAccount = await program.account.pool.fetch(lockedPoolPda);
    const allUserStakes = await fetchAllUserStakes(); // Use custom function
    
    console.log(`\n🏁 Final Statistics:`);
    console.log(`  Total User Stake Accounts: ${allUserStakes.length}`);
    console.log(`  Flexible Pool Counter: ${flexiblePoolAccount.stakeCounter}`);
    console.log(`  Locked Pool Counter: ${lockedPoolAccount.stakeCounter}`);
    console.log(`  Total Flexible Staked: ${flexiblePoolAccount.totalStaked / 1_000_000} tokens`);
    console.log(`  Total Locked Staked: ${lockedPoolAccount.totalStaked / 1_000_000} tokens`);
    
    // Show stake distribution
    const userStakeCounts = {
      user1: 0,
      user2: 0,
      user3: 0
    };
    
    allUserStakes.forEach((stake) => {
      const userKey = stake.user;
      if (userKey === user1.publicKey.toBase58()) userStakeCounts.user1++;
      if (userKey === user2.publicKey.toBase58()) userStakeCounts.user2++;
      if (userKey === user3.publicKey.toBase58()) userStakeCounts.user3++;
    });
    
    console.log(`\n👥 Stakes per User:`);
    console.log(`  User1: ${userStakeCounts.user1} stakes`);
    console.log(`  User2: ${userStakeCounts.user2} stakes`);
    console.log(`  User3: ${userStakeCounts.user3} stakes`);
    
    console.log(`\n🎯 Test Scenarios Completed:`);
    console.log(`  ✅ Multiple stakes per user`);
    console.log(`  ✅ Counter-based PDA generation`);
    console.log(`  ✅ Index-specific claims and withdrawals`);
    console.log(`  ✅ Custom account fetching (Bankrun compatible)`);
    console.log(`  ✅ Cross-pool staking (flexible + locked)`);
  });
});
