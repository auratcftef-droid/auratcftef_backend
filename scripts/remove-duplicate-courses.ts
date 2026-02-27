import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function removeDuplicateCourses() {
  try {
    console.log('🔍 Finding duplicate courses...');

    // Get all courses
    const allCourses = await prisma.course.findMany({
      include: {
        lessons_data: true,
        createdBy: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    console.log(`📊 Total courses found: ${allCourses.length}`);

    // Group courses by normalized title
    const courseGroups = new Map<string, typeof allCourses>();
    
    for (const course of allCourses) {
      const normalizedTitle = course.title.trim().toLowerCase();
      
      if (!courseGroups.has(normalizedTitle)) {
        courseGroups.set(normalizedTitle, []);
      }
      courseGroups.get(normalizedTitle)!.push(course);
    }

    console.log(`📦 Found ${courseGroups.size} unique course titles`);

    let totalDuplicates = 0;
    let totalDeleted = 0;

    // For each group, keep the best course and delete the rest
    for (const [normalizedTitle, courses] of courseGroups.entries()) {
      if (courses.length > 1) {
        console.log(`\n🔄 Processing "${courses[0].title}" (${courses.length} duplicates)`);
        totalDuplicates += courses.length - 1;

        // Find the best course to keep (most lessons, or most recent)
        const bestCourse = courses.reduce((best, current) => {
          const bestLessons = best.lessons_data?.length || 0;
          const currentLessons = current.lessons_data?.length || 0;
          
          if (currentLessons > bestLessons) return current;
          if (currentLessons === bestLessons && current.createdAt > best.createdAt) return current;
          return best;
        });

        console.log(`✅ Keeping course: ${bestCourse.id} (${bestCourse.lessons_data?.length || 0} lessons, created: ${bestCourse.createdAt.toISOString()})`);

        // Delete all other courses in the group
        const coursesToDelete = courses.filter(c => c.id !== bestCourse.id);
        
        for (const courseToDelete of coursesToDelete) {
          console.log(`🗑️  Deleting duplicate: ${courseToDelete.id} (${courseToDelete.lessons_data?.length || 0} lessons)`);
          
          // Delete course (cascade will delete lessons)
          await prisma.course.delete({
            where: { id: courseToDelete.id }
          });
          
          totalDeleted++;
        }
      }
    }

    console.log(`\n✅ Cleanup complete!`);
    console.log(`   - Total duplicates found: ${totalDuplicates}`);
    console.log(`   - Total deleted: ${totalDeleted}`);
    console.log(`   - Remaining unique courses: ${courseGroups.size}`);

  } catch (error) {
    console.error('❌ Error removing duplicate courses:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run the script
removeDuplicateCourses()
  .then(() => {
    console.log('✨ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Script failed:', error);
    process.exit(1);
  });


