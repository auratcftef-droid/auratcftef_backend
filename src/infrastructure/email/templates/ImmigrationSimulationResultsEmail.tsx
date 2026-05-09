import * as React from 'react';
import { Section, Text, Row, Column } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface ImmigrationResultsData {
    firstName: string;
    email: string;
    country: string;
    immigrationType: string;
    finalScore: number;
    feedback: string;
    completedAt: Date;
}

export const ImmigrationSimulationResultsEmail = (data: ImmigrationResultsData) => {
    const getScoreLevel = (score: number) => {
        if (score >= 90) return 'Très Favorable';
        if (score >= 75) return 'Favorable';
        if (score >= 60) return 'Acceptable';
        if (score >= 50) return 'Risqué';
        return 'Défavorable';
    };

    const completedDate = new Date(data.completedAt).toLocaleString('fr-FR');
    const levelText = getScoreLevel(data.finalScore);

    // Decide color scale for main score
    let scoreColorClass = "text-[#ef4444]"; // red
    let scoreBgClass = "bg-[#fef2f2] border-[#fca5a5]";
    if (data.finalScore >= 75) {
        scoreColorClass = "text-[#16a34a]"; // green
        scoreBgClass = "bg-[#f0fdf4] border-[#86efac]";
    } else if (data.finalScore >= 60) {
        scoreColorClass = "text-[#ea580c]"; // orange
        scoreBgClass = "bg-[#fff7ed] border-[#fdba74]";
    }

    return (
        <EmailLayout previewText="Vos résultats de simulation d'entrevue">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Résultats d'Entrevue
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Votre simulation d'entrevue d'immigration pour {data.country} ({data.immigrationType}) est maintenant terminée. Voici l'évaluation de vos performances.
            </Text>

            {/* Main Score Highlight */}
            <Section className={`border rounded-xl p-8 mb-8 text-center ${scoreBgClass}`}>
                <Text className="m-0 text-sm font-bold text-textLight uppercase tracking-widest mb-2">
                    Score Final de Préparation
                </Text>
                <Text className={`m-0 text-5xl font-black tracking-tight mb-2 font-mono ${scoreColorClass}`}>
                    {data.finalScore.toFixed(1)} <span className="text-xl">/ 100</span>
                </Text>
                <Text className={`m-0 text-lg font-bold ${scoreColorClass}`}>
                    Avis Simulacre : {levelText}
                </Text>
            </Section>

            {/* Feedback Section */}
            <Text className="m-0 text-xl font-bold text-textDark mb-4">
                Rapport de l'Officier (IA)
            </Text>

            <Section className="bg-[#f8fafc] border border-borderLight rounded-xl p-6 mb-8">
                <Text className="m-0 text-sm text-textDark leading-relaxed whitespace-pre-wrap">
                    {data.feedback}
                </Text>
            </Section>

            <Text className="m-0 text-xs text-textLight mt-8 border-t border-borderLight pt-4 text-center">
                Simulation enregistrée le {completedDate}.
                Pour en savoir plus, connectez-vous à votre tableau de bord étudiant.
            </Text>
        </EmailLayout>
    );
};

export default ImmigrationSimulationResultsEmail;
