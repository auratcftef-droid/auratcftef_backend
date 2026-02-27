import { CourseCategory } from '@prisma/client';

/**
 * Returns appropriate images for tests based on category
 * Uses high-quality Unsplash images that are relevant to each test category
 * 
 * Categories mapping:
 * - COMPREHENSION_ORALE (listening) -> 2 different images
 * - COMPREHENSION_ECRITE (reading) -> 2 different images  
 * - EXPRESSION_ORALE (oral) -> 2 different images
 * - EXPRESSION_ECRITE (writing) -> 2 different images
 */
export function getTestImage(category: CourseCategory, index: number = 0): string {
  const images: Record<CourseCategory, string[]> = {
    WRITING: [
      'https://images.unsplash.com/photo-1455390582262-044cdead277a?w=800&h=600&fit=crop&q=80', // Writing with pen and paper
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'  // French writing/notebook
    ],
    ORAL: [
      'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&h=600&fit=crop&q=80', // Person speaking/presentation
      'https://images.unsplash.com/photo-1505373877841-8d25f7d46678?w=800&h=600&fit=crop&q=80'  // Microphone/speaking
    ],
    READING: [
      'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=800&h=600&fit=crop&q=80', // Person reading book
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'  // Open book/reading material
    ],
    LISTENING: [
      'https://images.unsplash.com/photo-1478737270239-2f02b77fc618?w=800&h=600&fit=crop&q=80', // Headphones/listening
      'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&h=600&fit=crop&q=80'  // Audio/listening device
    ],
    GRAMMAR: [
      'https://images.unsplash.com/photo-1456513080510-7bf3a84b82f8?w=800&h=600&fit=crop&q=80', // Grammar book/study
      'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=800&h=600&fit=crop&q=80'  // Language learning materials
    ],
    VOCABULARY: [
      'https://images.unsplash.com/photo-1503676260728-1c00da094a0b?w=800&h=600&fit=crop&q=80', // Dictionary/vocabulary
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'  // Word cards/flashcards
    ],
    TCF_TEF: [
      'https://images.unsplash.com/photo-1456513080510-7bf3a84b82f8?w=800&h=600&fit=crop&q=80', // Official test materials
      'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=800&h=600&fit=crop&q=80'  // Test preparation
    ]
  };

  const categoryImages = images[category] || images.WRITING;
  // Use index to cycle through available images for variety
  return categoryImages[index % categoryImages.length];
}

/**
 * Gets a random image for a category (useful for variety)
 * Maps section names to categories for proper image selection
 */
export function getRandomTestImage(category: CourseCategory | string): string {
  // Map section names to categories
  const categoryMap: Record<string, CourseCategory> = {
    'comprehension_orale': 'LISTENING',
    'comprehension_ecrite': 'READING',
    'expression_orale': 'ORAL',
    'expression_ecrite': 'WRITING',
    'COMPREHENSION_ORALE': 'LISTENING',
    'COMPREHENSION_ECRITE': 'READING',
    'EXPRESSION_ORALE': 'ORAL',
    'EXPRESSION_ECRITE': 'WRITING',
  };
  
  // Normalize category
  const normalizedCategory = categoryMap[category] || (category as CourseCategory);
  
  const images: Record<CourseCategory, string[]> = {
    WRITING: [
      'https://images.unsplash.com/photo-1455390582262-044cdead277a?w=800&h=600&fit=crop&q=80', // Writing with pen and paper
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'  // French writing/notebook
    ],
    ORAL: [
      'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&h=600&fit=crop&q=80', // Person speaking/presentation
      'https://images.unsplash.com/photo-1505373877841-8d25f7d46678?w=800&h=600&fit=crop&q=80'  // Microphone/speaking
    ],
    READING: [
      'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=800&h=600&fit=crop&q=80', // Person reading book
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'  // Open book/reading material
    ],
    LISTENING: [
      'https://images.unsplash.com/photo-1478737270239-2f02b77fc618?w=800&h=600&fit=crop&q=80', // Headphones/listening
      'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&h=600&fit=crop&q=80'  // Audio/listening device
    ],
    GRAMMAR: [
      'https://images.unsplash.com/photo-1456513080510-7bf3a84b82f8?w=800&h=600&fit=crop&q=80',
      'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=800&h=600&fit=crop&q=80'
    ],
    VOCABULARY: [
      'https://images.unsplash.com/photo-1503676260728-1c00da094a0b?w=800&h=600&fit=crop&q=80',
      'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&h=600&fit=crop&q=80'
    ],
    TCF_TEF: [
      'https://images.unsplash.com/photo-1456513080510-7bf3a84b82f8?w=800&h=600&fit=crop&q=80',
      'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=800&h=600&fit=crop&q=80'
    ]
  };

  const categoryImages = images[category] || images.WRITING;
  const randomIndex = Math.floor(Math.random() * categoryImages.length);
  return categoryImages[randomIndex];
}

