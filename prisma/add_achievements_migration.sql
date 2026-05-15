-- Migration: Add default achievements to achievements table
-- This SQL inserts all achievement templates that users can unlock
-- Run with: psql $DATABASE_URL -f add_achievements_migration.sql
-- Or: npx prisma db execute --file add_achievements_migration.sql

-- Test-related achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Premier test complété', 'First test completed', 'Vous avez complété votre premier test avec succès.', 'You have successfully completed your first test.', 'Target', 'TEST', 10, '{"type": "complete_tests", "count": 1}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '5 tests complétés', '5 tests completed', 'Vous avez complété 5 tests. Continuez ainsi !', 'You have completed 5 tests. Keep it up!', 'Target', 'TEST', 25, '{"type": "complete_tests", "count": 5}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '10 tests complétés', '10 tests completed', 'Vous avez complété 10 tests. Excellente progression !', 'You have completed 10 tests. Excellent progress!', 'Target', 'TEST', 50, '{"type": "complete_tests", "count": 10}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Score parfait', 'Perfect score', 'Vous avez obtenu 100% à un test. Félicitations !', 'You scored 100% on a test. Congratulations!', 'Crown', 'TEST', 50, '{"type": "perfect_score"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Score au-dessus de 80%', 'Score above 80%', 'Vous avez obtenu plus de 80% à un test. Très bien !', 'You scored above 80% on a test. Well done!', 'Star', 'TEST', 20, '{"type": "score_threshold", "threshold": 80}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Score au-dessus de 90%', 'Score above 90%', 'Vous avez obtenu plus de 90% à un test. Excellent !', 'You scored above 90% on a test. Excellent!', 'Star', 'TEST', 30, '{"type": "score_threshold", "threshold": 90}'::jsonb, true, NOW(), NOW());

-- Streak achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Série de 3 jours', '3-day streak', 'Vous avez étudié 3 jours de suite. Impressionnant !', 'You studied for 3 consecutive days. Impressive!', 'Flame', 'STREAK', 15, '{"type": "streak_days", "days": 3}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Série de 7 jours', '7-day streak', 'Vous avez étudié 7 jours de suite. Incroyable détermination !', 'You studied for 7 consecutive days. Incredible dedication!', 'Flame', 'STREAK', 30, '{"type": "streak_days", "days": 7}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Série de 30 jours', '30-day streak', 'Vous avez étudié 30 jours de suite. Légendaire !', 'You studied for 30 consecutive days. Legendary!', 'Flame', 'STREAK', 100, '{"type": "streak_days", "days": 30}'::jsonb, true, NOW(), NOW());

-- Level achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Niveau A1 atteint', 'Level A1 reached', 'Vous avez atteint le niveau A1 en français.', 'You have reached A1 level in French.', 'Trophy', 'LEVEL', 20, '{"type": "reach_level", "level": "A1"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Niveau A2 atteint', 'Level A2 reached', 'Vous avez atteint le niveau A2 en français.', 'You have reached A2 level in French.', 'Trophy', 'LEVEL', 30, '{"type": "reach_level", "level": "A2"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Niveau B1 atteint', 'Level B1 reached', 'Vous avez atteint le niveau B1 en français. Bon progrès !', 'You have reached B1 level in French. Good progress!', 'Trophy', 'LEVEL', 40, '{"type": "reach_level", "level": "B1"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Niveau B2 atteint', 'Level B2 reached', 'Vous avez atteint le niveau B2 en français. Excellent !', 'You have reached B2 level in French. Excellent!', 'Trophy', 'LEVEL', 50, '{"type": "reach_level", "level": "B2"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Niveau C1 atteint', 'Level C1 reached', 'Vous avez atteint le niveau C1 en français. Maîtrise avancée !', 'You have reached C1 level in French. Advanced mastery!', 'Trophy', 'LEVEL', 75, '{"type": "reach_level", "level": "C1"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Niveau C2 atteint', 'Level C2 reached', 'Vous avez atteint le niveau C2 en français. Maîtrise parfaite !', 'You have reached C2 level in French. Perfect mastery!', 'Crown', 'LEVEL', 100, '{"type": "reach_level", "level": "C2"}'::jsonb, true, NOW(), NOW());

-- Simulation achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Première simulation', 'First simulation', 'Vous avez complété votre première simulation.', 'You completed your first simulation.', 'Gem', 'SIMULATION', 15, '{"type": "complete_first_simulation"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '5 simulations complétées', '5 simulations completed', 'Vous avez complété 5 simulations. Bravo !', 'You completed 5 simulations. Great job!', 'Gem', 'SIMULATION', 35, '{"type": "complete_simulations", "count": 5}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '10 simulations complétées', '10 simulations completed', 'Vous avez complété 10 simulations. Expert !', 'You completed 10 simulations. Expert!', 'Gem', 'SIMULATION', 60, '{"type": "complete_simulations", "count": 10}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Score de simulation 90%+', 'Simulation score 90%+', 'Vous avez obtenu plus de 90% à une simulation.', 'You scored above 90% on a simulation.', 'Star', 'SIMULATION', 40, '{"type": "simulation_score", "threshold": 90}'::jsonb, true, NOW(), NOW());

-- Course/Learning achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Première leçon complétée', 'First lesson completed', 'Vous avez complété votre première leçon.', 'You completed your first lesson.', 'BookOpen', 'COURSE', 5, '{"type": "complete_first_course"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '5 leçons complétées', '5 lessons completed', 'Vous avez complété 5 leçons. Continuez !', 'You completed 5 lessons. Keep going!', 'BookOpen', 'COURSE', 15, '{"type": "complete_lessons", "count": 5}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '10 leçons complétées', '10 lessons completed', 'Vous avez complété 10 leçons. Excellent !', 'You completed 10 lessons. Excellent!', 'BookOpen', 'COURSE', 30, '{"type": "complete_lessons", "count": 10}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Premier cours complété', 'First course completed', 'Vous avez terminé votre premier cours entier.', 'You completed your first full course.', 'CheckCircle2', 'COURSE', 25, '{"type": "complete_first_course"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '3 cours complétés', '3 courses completed', 'Vous avez terminé 3 cours. Impressionnant !', 'You completed 3 full courses. Impressive!', 'CheckCircle2', 'COURSE', 50, '{"type": "complete_courses", "count": 3}'::jsonb, true, NOW(), NOW());

-- Skill-specific achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Expert en grammaire', 'Grammar expert', 'Vous avez excellé dans les tests de grammaire.', 'You excelled in grammar tests.', 'CheckCircle2', 'SKILL', 25, '{"type": "skill_mastery", "skill": "grammar"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Expert en vocabulaire', 'Vocabulary expert', 'Vous avez excellé dans les tests de vocabulaire.', 'You excelled in vocabulary tests.', 'BookOpen', 'SKILL', 25, '{"type": "skill_mastery", "skill": "vocabulary"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Expert en compréhension orale', 'Listening expert', 'Vous avez excellé dans les tests de compréhension orale.', 'You excelled in listening tests.', 'Headphones', 'SKILL', 25, '{"type": "skill_mastery", "skill": "listening"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Expert en compréhension écrite', 'Reading expert', 'Vous avez excellé dans les tests de compréhension écrite.', 'You excelled in reading tests.', 'BookOpen', 'SKILL', 25, '{"type": "skill_mastery", "skill": "reading"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Expert en expression écrite', 'Writing expert', 'Vous avez excellé dans les tests d''expression écrite.', 'You excelled in writing tests.', 'PenTool', 'SKILL', 30, '{"type": "skill_mastery", "skill": "writing"}'::jsonb, true, NOW(), NOW());

-- Special achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Test rapide', 'Quick test', 'Vous avez complété un test en moins de 50% du temps imparti.', 'You completed a test in less than 50% of the allotted time.', 'Zap', 'SPECIAL', 20, '{"type": "speed_test"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Étudiant assidu', 'Diligent student', 'Vous avez passé plus de 10 heures sur la plateforme.', 'You spent over 10 hours on the platform.', 'Clock', 'SPECIAL', 40, '{"type": "time_spent", "hours": 10}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Premier pas', 'First step', 'Bienvenue ! Vous avez commencé votre parcours d''apprentissage.', 'Welcome! You started your learning journey.', 'Rocket', 'SPECIAL', 5, '{"type": "first_login"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Progression constante', 'Steady progress', 'Vous avez amélioré votre score sur 3 tests consécutifs.', 'You improved your score on 3 consecutive tests.', 'TrendingUp', 'SPECIAL', 30, '{"type": "improvement_streak", "count": 3}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Médaille d''or', 'Gold medal', 'Vous avez débloqué 20 réalisations. Légende !', 'You unlocked 20 achievements. Legend!', 'Medal', 'SPECIAL', 100, '{"type": "total_achievements", "count": 20}'::jsonb, true, NOW(), NOW());

-- Immigration simulation specific
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Première simulation d''immigration', 'First immigration simulation', 'Vous avez complété votre première simulation d''entretien d''immigration.', 'You completed your first immigration interview simulation.', 'MessageCircle', 'SIMULATION', 20, '{"type": "immigration_sim_first"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Immigration Pro', 'Immigration Pro', 'Vous avez complété 5 simulations d''immigration.', 'You completed 5 immigration simulations.', 'MessageCircle', 'SIMULATION', 45, '{"type": "immigration_sim_count", "count": 5}'::jsonb, true, NOW(), NOW());

-- Voice simulation specific
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Première simulation vocale', 'First voice simulation', 'Vous avez complété votre première simulation vocale.', 'You completed your first voice simulation.', 'Mic', 'SIMULATION', 20, '{"type": "voice_sim_first"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Voix experte', 'Voice expert', 'Vous avez complété 5 simulations vocales.', 'You completed 5 voice simulations.', 'Mic', 'SIMULATION', 45, '{"type": "voice_sim_count", "count": 5}'::jsonb, true, NOW(), NOW());

-- AI interaction achievements
INSERT INTO "achievements" (id, name, "nameEn", description, "descriptionEn", icon, category, points, requirements, "isActive", "createdAt", "updatedAt") VALUES
(gen_random_uuid(), 'Premier message IA', 'First AI message', 'Vous avez envoyé votre premier message à l''IA.', 'You sent your first message to the AI.', 'MessageCircle', 'AI', 5, '{"type": "ai_message_first"}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), '50 messages IA', '50 AI messages', 'Vous avez envoyé 50 messages à l''IA.', 'You sent 50 messages to the AI.', 'MessageCircle', 'AI', 20, '{"type": "ai_message_count", "count": 50}'::jsonb, true, NOW(), NOW()),
(gen_random_uuid(), 'Apprentissage IA', 'AI learning', 'Vous avez utilisé l''IA pour améliorer votre français.', 'You used the AI to improve your French.', 'Lightbulb', 'AI', 15, '{"type": "ai_learning"}'::jsonb, true, NOW(), NOW());

-- Prevent duplicate entries on re-run
-- This migration uses gen_random_uuid() so each run creates new IDs
-- To make it idempotent, uncomment the following:
-- ON CONFLICT (name) DO NOTHING;
-- Note: Requires unique constraint on name column

SELECT '✅ Default achievements migration completed successfully!' AS result;
