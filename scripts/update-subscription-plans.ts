import { PrismaClient, SubscriptionTier } from '@prisma/client';

const prisma = new PrismaClient();

const plans = [
  {
    tier: SubscriptionTier.FREE,
    name: 'Gratuit',
    nameEn: 'Free',
    description: 'Découverte (A1-A2)',
    descriptionEn: 'Discovery (A1-A2)',
    price: 0,
    features: [
      'Cours A1-A2 uniquement',
      '1 simulation vocale',
      '1 simulation immigration',
      '1 simulation TCF/TEF',
      '1 test blanc',
      '1 session live',
      '30 messages IA'
    ],
    maxVoiceSims: 1,
    maxImmSims: 1,
    maxTcfTefSims: 1,
    maxTests: 1,
    maxLiveSessions: 1,
    maxAiMessages: 30,
    isPopular: false
  },
  {
    tier: SubscriptionTier.ESSENTIAL,
    name: 'Essentiel',
    nameEn: 'Essential',
    description: 'Base pour démarrer (A1-B1)',
    descriptionEn: 'Basics to get started (A1-B1)',
    price: 15000,
    features: [
      'Cours A1-B1',
      '10 simulations vocales par mois',
      '10 simulations immigration par mois',
      '5 simulations TCF/TEF par mois',
      '15 tests blancs par mois',
      '30 sessions live par mois',
      '150 messages IA par mois',
      'Support par email'
    ],
    maxVoiceSims: 10,
    maxImmSims: 10,
    maxTcfTefSims: 5,
    maxTests: 15,
    maxLiveSessions: 30,
    maxAiMessages: 150,
    isPopular: false
  },
  {
    tier: SubscriptionTier.PREMIUM,
    name: 'Premium',
    nameEn: 'Premium',
    description: 'Tout inclus pour réussir (A1-C2)',
    descriptionEn: 'All-inclusive for success (A1-C2)',
    price: 35000,
    features: [
      'Cours complets (A1–C2)',
      '25 simulations vocales par mois',
      '25 simulations immigration par mois',
      '25 simulations TCF/TEF par mois',
      '30 tests blancs par mois',
      'Sessions live illimitées',
      '200 messages IA par mois',
      'Support prioritaire'
    ],
    maxVoiceSims: 25,
    maxImmSims: 25,
    maxTcfTefSims: 25,
    maxTests: 30,
    maxLiveSessions: -1,
    maxAiMessages: 200,
    isPopular: true
  },
  {
    tier: SubscriptionTier.PRO,
    name: 'Pro',
    nameEn: 'Pro',
    description: 'Pour objectifs intensifs',
    descriptionEn: 'For intensive goals',
    price: 55000,
    features: [
      'Cours complets (A1–C2) + 1-on-1',
      '35 simulations vocales par mois',
      '35 simulations immigration par mois',
      '45 simulations TCF/TEF par mois',
      '50 tests blancs par mois',
      'Sessions live illimitées',
      '250 messages IA par mois',
      'Garantie de réussite'
    ],
    maxVoiceSims: 35,
    maxImmSims: 35,
    maxTcfTefSims: 45,
    maxTests: 50,
    maxLiveSessions: -1,
    maxAiMessages: 250,
    isPopular: false
  }
];

async function main() {
  console.log('🔄 Updating subscription plans...');

  for (const plan of plans) {
    await (prisma as any).subscriptionPlan.upsert({
      where: {
        tier_billingCycle: {
          tier: plan.tier,
          billingCycle: 'monthly'
        }
      },
      update: {
        name: plan.name,
        nameEn: plan.nameEn,
        description: plan.description,
        descriptionEn: plan.descriptionEn,
        price: plan.price,
        currency: 'FCFA',
        billingCycle: 'monthly',
        features: plan.features,
        maxVoiceSims: plan.maxVoiceSims,
        maxImmSims: plan.maxImmSims,
        maxTcfTefSims: plan.maxTcfTefSims,
        maxTests: plan.maxTests,
        maxLiveSessions: plan.maxLiveSessions,
        maxAiMessages: plan.maxAiMessages,
        isPopular: plan.isPopular,
        isActive: true
      },
      create: {
        tier: plan.tier,
        name: plan.name,
        nameEn: plan.nameEn,
        description: plan.description,
        descriptionEn: plan.descriptionEn,
        price: plan.price,
        currency: 'FCFA',
        billingCycle: 'monthly',
        features: plan.features,
        maxVoiceSims: plan.maxVoiceSims,
        maxImmSims: plan.maxImmSims,
        maxTcfTefSims: plan.maxTcfTefSims,
        maxTests: plan.maxTests,
        maxLiveSessions: plan.maxLiveSessions,
        maxAiMessages: plan.maxAiMessages,
        isPopular: plan.isPopular,
        isActive: true
      }
    });
    console.log(`✔ Updated plan for tier ${plan.tier}`);
  }

  console.log('✅ Subscription plans are up to date.');
}

main()
  .catch((error) => {
    console.error('❌ Failed to update subscription plans', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
