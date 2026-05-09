import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface TestResultEmailProps {
    firstName: string;
    testName: string;
    score: number;
    totalQuestions: number;
    percentage: number;
    level: string;
    recommendations?: string[];
}

export const TestResultEmail: React.FC<TestResultEmailProps> = ({
    firstName,
    testName,
    score,
    totalQuestions,
    percentage,
    level,
}) => {
    // Determine color based on score percentage
    let scoreColor = '#ef4444'; // Red for < 50%
    if (percentage >= 80) scoreColor = '#22c55e'; // Green for >= 80%
    else if (percentage >= 50) scoreColor = '#f59e0b'; // Amber for 50-79%

    const dashboardUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/tests`;

    return (
        <EmailLayout previewText={`Résultats disponibles pour ${testName}`}>
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>
                <Text className="text-gray-800 text-base mb-4 leading-relaxed">
                    Les résultats de votre test <strong>"{testName}"</strong> sont disponibles.
                </Text>
            </Section>

            <Section className="bg-[#f8fafc] border border-[#e2e8f0] rounded-lg p-6 mb-8 text-center">
                <Text className="text-sm text-[#64748b] font-medium uppercase tracking-widest mb-2 m-0 mt-0">
                    Votre Score
                </Text>
                <Text
                    className="text-5xl font-extrabold m-0 leading-none mb-3"
                    style={{ color: scoreColor }}
                >
                    {percentage.toFixed(0)}%
                </Text>
                <Text className="text-base text-[#334155] font-medium m-0 mb-4">
                    {score} bonnes réponses sur {totalQuestions}
                </Text>

                <div className="inline-block bg-white border border-[#e2e8f0] rounded-full px-5 py-2">
                    <Text className="text-sm font-semibold text-[#0f172a] m-0">
                        Niveau estimé : {level}
                    </Text>
                </div>
            </Section>

            <Section className="text-center mb-6">
                <Button
                    href={dashboardUrl}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Voir le détail des résultats
                </Button>
            </Section>
        </EmailLayout>
    );
};

export default TestResultEmail;
