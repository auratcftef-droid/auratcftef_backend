import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function addPassageToQuestion() {
  try {
    const questionId = 'cmikbwpyi0008dx9yr2kf99lt';
    
    // Sample passage for testing - replace with actual content
    const samplePassage = `Le voyage de Pierre

Pierre avait prévu de partir en vacances depuis des mois. Il avait réservé son billet d'avion, réservé son hôtel à Paris et préparé son itinéraire en détail. Il devait visiter la Tour Eiffel, le Louvre et Montmartre. Ses valises étaient prêtes et il ne restait plus qu'à faire ses adieux.

Cependant, la veille de son départ, Pierre a reçu un appel inattendu de son entreprise. Son directeur lui a demandé de rester pour gérer une urgence importante qui ne pouvait pas attendre. Pierre était déçu, mais il savait que son travail était prioritaire. Il a dû annuler son voyage et remettre ses projets à plus tard.

Malgré cette déception, Pierre a décidé de profiter de son temps libre pour explorer sa propre ville et découvrir des endroits qu'il n'avait jamais visités auparavant. Il a réalisé que l'aventure peut se trouver partout, pas seulement dans des endroits lointains.`;

    const updatedQuestion = await prisma.testQuestion.update({
      where: { id: questionId },
      data: {
        passage: samplePassage
      }
    });

    console.log('Passage added successfully to question:', updatedQuestion.id);
  } catch (error) {
    console.error('Error adding passage to question:', error);
  } finally {
    await prisma.$disconnect();
  }
}

addPassageToQuestion();
