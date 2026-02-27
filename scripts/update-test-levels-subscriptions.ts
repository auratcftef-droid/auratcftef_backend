import { PrismaClient, CourseLevel, SubscriptionTier } from '@prisma/client';

const prisma = new PrismaClient();

async function updateTestLevelsAndSubscriptions() {
  try {
    console.log('🔍 Finding tests to update...');

    // Get all tests
    const allTests = await prisma.test.findMany({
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

    let totalUpdated = 0;

    // For each group, update the primary test with all levels and subscriptions
    for (const [normalizedTitle, tests] of testGroups.entries()) {
      // Find the primary test (most recent or with most questions)
      const primaryTest = tests.reduce((best, current) => {
        if (current.createdAt > best.createdAt) return current;
        if (current.questionCount > best.questionCount) return current;
        return best;
      });

      // Aggregate all levels from all tests in the group
      const allLevelsSet = new Set<CourseLevel>();
      tests.forEach(t => {
        allLevelsSet.add(t.level);
      });
      const aggregatedLevels = Array.from(allLevelsSet);

      // Aggregate all subscriptions from all tests in the group
      const allSubscriptionsSet = new Set<SubscriptionTier>();
      tests.forEach(t => {
        allSubscriptionsSet.add(t.requiredTier);
      });
      const aggregatedSubscriptions = Array.from(allSubscriptionsSet);

      // Determine requiredTier: if FREE is in subscriptions, use FREE, otherwise use the lowest paid tier
      const hasFree = aggregatedSubscriptions.includes(SubscriptionTier.FREE);
      const tierHierarchy = { 
        [SubscriptionTier.FREE]: 0, 
        [SubscriptionTier.ESSENTIAL]: 1, 
        [SubscriptionTier.PREMIUM]: 2, 
        [SubscriptionTier.PRO]: 3 
      };
      const sortedSubscriptions = [...aggregatedSubscriptions].sort((a, b) => {
        const aLevel = tierHierarchy[a] ?? 999;
        const bLevel = tierHierarchy[b] ?? 999;
        return aLevel - bLevel;
      });
      const requiredTier = hasFree ? SubscriptionTier.FREE : sortedSubscriptions[0];

      console.log(`\n🔄 Updating "${primaryTest.title}"`);
      console.log(`   Levels: ${aggregatedLevels.join(', ')}`);
      console.log(`   Subscriptions: ${aggregatedSubscriptions.join(', ')}`);
      console.log(`   Required Tier: ${requiredTier}`);

      // Update the primary test with aggregated data
      await prisma.test.update({
        where: { id: primaryTest.id },
        data: {
          availableLevels: aggregatedLevels as any, // Prisma will serialize this to JSON
          availableSubscriptions: aggregatedSubscriptions as any, // Prisma will serialize this to JSON
          level: aggregatedLevels[0], // Keep first level as primary for display
          requiredTier: requiredTier, // Use FREE if available, otherwise lowest tier
        }
      });

      totalUpdated++;
      console.log(`✅ Updated test: ${primaryTest.id}`);
    }

    console.log(`\n✅ Update complete!`);
    console.log(`   - Total tests updated: ${totalUpdated}`);

  } catch (error) {
    console.error('❌ Error updating tests:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run the script
updateTestLevelsAndSubscriptions()
  .then(() => {
    console.log('✨ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Script failed:', error);
    process.exit(1);
  });

