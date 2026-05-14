const { PrismaClient } = require('@prisma/client');

async function updateDurationDefault() {
  const prisma = new PrismaClient();
  
  try {
    console.log('Updating VoiceSimulation duration from 300 to 600 seconds...');
    
    // Update existing simulations that have duration = 300 (old default)
    const result = await prisma.voiceSimulation.updateMany({
      where: {
        duration: 300
      },
      data: {
        duration: 600
      }
    });
    
    console.log(`Updated ${result.count} voice simulation records from 300s to 600s`);
    console.log('Duration update completed successfully!');
  } catch (error) {
    console.error('Error updating duration:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

updateDurationDefault();
