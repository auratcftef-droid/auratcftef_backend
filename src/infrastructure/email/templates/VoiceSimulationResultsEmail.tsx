import * as React from 'react';
import { Section, Text, Row, Column } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface VoiceResultsData {
    firstName: string;
    email: string;
    overallScore: number;
    fluencyScore: number;
    grammarScore: number;
    vocabularyScore: number;
    pronunciationScore: number;
    coherenceScore: number;
    feedback: string;
    completedAt: Date;
}

export const VoiceSimulationResultsEmail = (data: VoiceResultsData) => {
    const getScoreLevel = (score: number) => {
        if (score >= 90) return 'Excellent';
        if (score >= 80) return 'Très bien';
        if (score >= 70) return 'Bien';
        if (score >= 60) return 'Satisfaisant';
        if (score >= 50) return 'Passable';
        return 'À améliorer';
    };

    const completedDate = new Date(data.completedAt).toLocaleString('fr-FR');
    const levelText = getScoreLevel(data.overallScore);

    // Decide color scale for main score
    let scoreColorClass = "text-[#ef4444]"; // red
    let scoreBgClass = "bg-[#fef2f2] border-[#fca5a5]";
    if (data.overallScore >= 80) {
        scoreColorClass = "text-[#16a34a]"; // green
        scoreBgClass = "bg-[#f0fdf4] border-[#86efac]";
    } else if (data.overallScore >= 60) {
        scoreColorClass = "text-[#ea580c]"; // orange
        scoreBgClass = "bg-[#fff7ed] border-[#fdba74]";
    }

    const scores = [
        { label: 'Fluidité', value: data.fluencyScore, max: 100 },
        { label: 'Grammaire', value: data.grammarScore, max: 100 },
        { label: 'Vocabulaire', value: data.vocabularyScore, max: 100 },
        { label: 'Prononciation', value: data.pronunciationScore, max: 100 },
        { label: 'Cohérence', value: data.coherenceScore, max: 100 },
    ];

    return (
        <EmailLayout previewText="Vos résultats de simulation sont disponibles">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Résultats de votre Simulation
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Félicitations pour avoir terminé votre simulation vocale TCF/TEF. Voici l'analyse détaillée de vos performances orales évaluées par notre IA.
            </Text>

            {/* Main Score Highlight */}
            <Section className={`border rounded-xl p-8 mb-8 text-center ${scoreBgClass}`}>
                <Text className="m-0 text-sm font-bold text-textLight uppercase tracking-widest mb-2">
                    Score Global
                </Text>
                <Text className={`m-0 text-5xl font-black tracking-tight mb-2 font-mono ${scoreColorClass}`}>
                    {data.overallScore.toFixed(1)} <span className="text-xl">/ 100</span>
                </Text>
                <Text className={`m-0 text-lg font-bold ${scoreColorClass}`}>
                    Niveau : {levelText}
                </Text>
            </Section>

            {/* Detailed Scores Grid */}
            <Text className="m-0 text-xl font-bold text-textDark mb-4">
                Détail par domaine
            </Text>

            <Section className="border border-borderLight rounded-xl p-6 mb-8 w-full">
                {scores.map((s, index) => (
                    <Row key={index} className="mb-4 last:mb-0">
                        <Column className="w-1/2">
                            <Text className="m-0 text-sm text-textLight font-medium">{s.label}</Text>
                        </Column>
                        <Column className="w-1/2 text-right">
                            <Text className="m-0 text-sm font-bold text-textDark">
                                {s.value.toFixed(1)} / {s.max}
                            </Text>
                        </Column>
                    </Row>
                ))}
            </Section>

            {/* Feedback Section */}
            <Text className="m-0 text-xl font-bold text-textDark mb-4">
                Commentaires & Retours
            </Text>

            <Section className="bg-[#f8fafc] border border-borderLight rounded-xl p-6 mb-8">
                <Text className="m-0 text-sm text-textDark leading-relaxed whitespace-pre-wrap">
                    {data.feedback}
                </Text>
            </Section>

            <Text className="m-0 text-xs text-textLight mt-8 border-t border-borderLight pt-4 text-center">
                Simulation enregistrée et complétée le {completedDate}.
                Pour plus de détails, connectez-vous à votre tableau de bord.
            </Text>
        </EmailLayout>
    );
};

export default VoiceSimulationResultsEmail;
