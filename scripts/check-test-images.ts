import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function checkTestImages() {
  try {
    console.log('🔍 Checking test images in database...\n');

    const tests = await prisma.test.findMany({
      select: {
        id: true,
        title: true,
        category: true,
        image: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    console.log(`📊 Found ${tests.length} tests\n`);

    for (const test of tests) {
      console.log(`Test: ${test.title}`);
      console.log(`  Category: ${test.category}`);
      console.log(`  Image: ${test.image || '❌ NO IMAGE'}`);
      console.log('');
    }

    const testsWithImages = tests.filter(t => t.image && t.image.trim() !== '');
    const testsWithoutImages = tests.filter(t => !t.image || t.image.trim() === '');

    console.log(`\n✅ Summary:`);
    console.log(`   - Tests with images: ${testsWithImages.length}`);
    console.log(`   - Tests without images: ${testsWithoutImages.length}`);

  } catch (error) {
    console.error('❌ Error checking test images:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

checkTestImages()
  .then(() => {
    console.log('✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('❌ Script failed:', error);
    process.exit(1);
  });

