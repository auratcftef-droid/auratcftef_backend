const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function updateLiveSessionUsage() {
  try {
    console.log('Starting live session usage update...');
    
    // Get all live session participants
    const participants = await prisma.liveSessionParticipant.findMany({
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            monthlyLiveSessions: true
          }
        }
      }
    });
    
    console.log(`Found ${participants.length} total participants`);
    
    // Group by user and count unique sessions
    const userSessionCounts = {};
    participants.forEach(participant => {
      const userId = participant.userId;
      if (!userSessionCounts[userId]) {
        userSessionCounts[userId] = {
          user: participant.user,
          sessionCount: 0,
          sessionIds: []
        };
      }
      userSessionCounts[userId].sessionCount++;
      userSessionCounts[userId].sessionIds.push(participant.liveSessionId);
    });
    
    console.log(`Found ${Object.keys(userSessionCounts).length} unique users`);
    
    // Update each user's monthlyLiveSessions count
    for (const [userId, data] of Object.entries(userSessionCounts)) {
      const currentCount = data.user.monthlyLiveSessions || 0;
      const actualCount = data.sessionCount;
      
      console.log(`User ${data.user.firstName} ${data.user.lastName}: current=${currentCount}, actual=${actualCount}`);
      
      if (currentCount !== actualCount) {
        console.log(`Updating user ${userId} from ${currentCount} to ${actualCount}`);
        
        await prisma.user.update({
          where: { id: userId },
          data: { monthlyLiveSessions: actualCount }
        });
        
        console.log(`Updated user ${userId}`);
      } else {
        console.log(`User ${userId} already has correct count`);
      }
    }
    
    console.log('Live session usage update completed successfully');
    
  } catch (error) {
    console.error('Error updating live session usage:', error);
  } finally {
    await prisma.$disconnect();
  }
}

// Run the script
updateLiveSessionUsage();
