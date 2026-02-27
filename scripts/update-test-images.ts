import { PrismaClient, CourseCategory } from '@prisma/client';
import { getRandomTestImage } from '../src/utils/testImages';

const prisma = new PrismaClient();

async function updateTestImages() {
  try {
    console.log('🖼️  Starting test image update...');

    // Get all tests without images or with placeholder images
    const tests = await prisma.test.findMany({
      where: {
        OR: [
          { image: null },
          { image: '' },
          { image: { contains: 'placeholder' } },
          { image: { contains: 'default' } }
        ]
      },
      select: {
        id: true,
        title: true,
        category: true,
        image: true
      }
    });

    console.log(`📊 Found ${tests.length} tests to update`);

    let updated = 0;
    let skipped = 0;

    for (const test of tests) {
      try {
        // Get appropriate image for category
        const imageUrl = getRandomTestImage(test.category as CourseCategory);

        await prisma.test.update({
          where: { id: test.id },
          data: { image: imageUrl }
        });

        console.log(`  ✅ Updated: ${test.title} (${test.category})`);
        updated++;
      } catch (error) {
        console.error(`  ❌ Failed to update test ${test.id}:`, error);
        skipped++;
      }
    }

    console.log(`\n✅ Image update complete!`);
    console.log(`   - Updated: ${updated} tests`);
    console.log(`   - Skipped: ${skipped} tests`);

  } catch (error) {
    console.error('❌ Error during image update:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run the update
updateTestImages()
  .then(() => {
    console.log('✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('❌ Script failed:', error);
    process.exit(1);
  });

