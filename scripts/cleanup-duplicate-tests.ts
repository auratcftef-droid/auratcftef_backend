import { PrismaClient, Test } from '@prisma/client';

const prisma = new PrismaClient();

type TestGroupKey = {
  normalizedTitle: string;
  description: string;
  type: string;
  category: string;
  duration: number;
  questionCount: number;
  difficulty: number;
  passingScore: number;
  tagsKey: string;
  aiPowered: boolean;
  hasAIFeedback: boolean;
  isOfficial: boolean;
  createdById: string;
};

const buildGroupKey = (test: Test): string => {
  const normalizedTitle = (test.title || '').trim().toLowerCase();
  const tagsKey = (test.tags || [])
    .map(tag => tag.trim())
    .sort()
    .join('|');

  const values: TestGroupKey = {
    normalizedTitle,
    description: test.description || '',
    type: test.type,
    category: test.category,
    duration: test.duration,
    questionCount: test.questionCount,
    difficulty: test.difficulty,
    passingScore: test.passingScore,
    tagsKey,
    aiPowered: test.aiPowered || false,
    hasAIFeedback: test.hasAIFeedback || false,
    isOfficial: test.isOfficial || false,
    createdById: test.createdById,
  };

  return Object.values(values).join('||');
};

const cleanupDuplicateTests = async () => {
  console.log('🔍 Starting duplicate test cleanup...');

  const allTests = await prisma.test.findMany({
    orderBy: { createdAt: 'asc' },
  });

  const groups = new Map<string, Test[]>();

  for (const test of allTests) {
    const key = buildGroupKey(test);

    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(test);
  }

  let totalDeleted = 0;
  let totalGroups = 0;

  for (const [key, testGroup] of groups.entries()) {
    if (testGroup.length <= 1) continue;

    totalGroups += 1;
    console.log(`\n🧹 Found ${testGroup.length} duplicates for key "${key.slice(0, 60)}..."`);

    const keepTest = testGroup[0];
    const duplicates = testGroup.slice(1);

    console.log(`  ✅ Keeping: ${keepTest.title} (level ${keepTest.level} / tier ${keepTest.requiredTier})`);

    duplicates.forEach(dup => {
      console.log(`  🗑️  Removing duplicate: ${dup.id} (level ${dup.level} / tier ${dup.requiredTier})`);
    });

    for (const duplicate of duplicates) {
      await prisma.test.delete({
        where: { id: duplicate.id },
      });
      totalDeleted += 1;
    }
  }

  console.log('\n✅ Duplicate cleanup finished.');
  console.log(`   - Groups cleaned: ${totalGroups}`);
  console.log(`   - Tests deleted: ${totalDeleted}`);
  console.log(`   - Remaining tests: ${allTests.length - totalDeleted}`);
};

cleanupDuplicateTests()
  .catch(error => {
    console.error('❌ Duplicate cleanup script failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });


