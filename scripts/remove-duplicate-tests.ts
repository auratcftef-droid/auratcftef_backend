import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function removeDuplicateTests() {
  try {
    console.log('🔍 Finding duplicate tests...');

    // Get all tests
    const allTests = await prisma.test.findMany({
      include: {
        createdBy: true,
        questions: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    console.log(`📊 Total tests found: ${allTests.length}`);

    // Group tests by normalized title
    const testGroups = new Map<string, typeof allTests>();
    
    for (const test of allTests) {
      const normalizedTitle = test.title.trim().toLowerCase();
      
      if (!testGroups.has(normalizedTitle)) {
        testGroups.set(normalizedTitle, []);
      }
      testGroups.get(normalizedTitle)!.push(test);
    }

    console.log(`📦 Found ${testGroups.size} unique test titles`);

    let totalDuplicates = 0;
    let totalDeleted = 0;

    // For each group, keep the best test and delete the rest
    for (const [normalizedTitle, tests] of testGroups.entries()) {
      if (tests.length > 1) {
        console.log(`\n🔄 Processing "${tests[0].title}" (${tests.length} duplicates)`);
        totalDuplicates += tests.length - 1;

        // Find the best test to keep (most questions, or most recent, or has image)
        const bestTest = tests.reduce((best, current) => {
          const bestQuestions = best.questions?.length || 0;
          const currentQuestions = current.questions?.length || 0;
          
          // Prefer test with more questions
          if (currentQuestions > bestQuestions) return current;
          if (currentQuestions === bestQuestions) {
            // If same questions, prefer one with image
            if (current.image && !best.image) return current;
            if (!current.image && best.image) return best;
            // If same, prefer most recent
            if (current.createdAt > best.createdAt) return current;
          }
          return best;
        });

        console.log(`✅ Keeping test: ${bestTest.id} (${bestTest.questions?.length || 0} questions, created: ${bestTest.createdAt.toISOString()}, image: ${bestTest.image ? 'yes' : 'no'})`);

        // Delete all other tests in the group
        const testsToDelete = tests.filter(t => t.id !== bestTest.id);
        
        for (const testToDelete of testsToDelete) {
          console.log(`🗑️  Deleting duplicate: ${testToDelete.id} (${testToDelete.questions?.length || 0} questions, level: ${testToDelete.level})`);
          
          // Delete test (cascade will delete questions and attempts)
          await prisma.test.delete({
            where: { id: testToDelete.id }
          });
          
          totalDeleted++;
        }
      }
    }

    console.log(`\n✅ Cleanup complete!`);
    console.log(`   - Total duplicates found: ${totalDuplicates}`);
    console.log(`   - Total deleted: ${totalDeleted}`);
    console.log(`   - Remaining unique tests: ${testGroups.size}`);

    // Verify no duplicates remain
    const remainingTests = await prisma.test.findMany({
      select: { title: true }
    });
    
    const titleCounts = new Map<string, number>();
    for (const test of remainingTests) {
      const normalized = test.title.trim().toLowerCase();
      titleCounts.set(normalized, (titleCounts.get(normalized) || 0) + 1);
    }
    
    const stillDuplicated = Array.from(titleCounts.entries()).filter(([_, count]) => count > 1);
    if (stillDuplicated.length > 0) {
      console.log(`\n⚠️  Warning: Still found duplicates:`);
      stillDuplicated.forEach(([title, count]) => {
        console.log(`   - "${title}": ${count} tests`);
      });
    } else {
      console.log(`\n✅ Verification: No duplicates remaining!`);
    }

  } catch (error) {
    console.error('❌ Error removing duplicate tests:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run the script
removeDuplicateTests()
  .then(() => {
    console.log('✨ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Script failed:', error);
    process.exit(1);
  });

