import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

interface VoiceSimulationReminderEmailProps {
    firstName: string;
    email: string;
    scheduledDate: string | Date;
    simulationId: string;
    userId: string;
}

export const VoiceSimulationReminderEmail = ({
    firstName,
    scheduledDate,
    simulationId,
    userId
}: VoiceSimulationReminderEmailProps) => {
    const dateObj = new Date(scheduledDate);
    const formattedDate = dateObj.toLocaleDateString('fr-FR', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const formattedTime = dateObj.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit'
    });

    const directAccessLink = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/voice-simulation/${simulationId}`;

    return (
        <EmailLayout previewText="Votre simulation vocale commence dans 30 minutes">
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>
                <Text className="text-gray-800 text-base mb-6">
                    Ceci est un rappel pour votre simulation vocale programmée. Veuillez trouver les détails ci-dessous.
                </Text>
            </Section>

            <Section className="bg-gray-50 border border-gray-200 rounded-lg p-6 mb-8">
                <div className="mb-4 pb-4 border-b border-gray-200">
                    <Text className="text-sm font-semibold text-gray-500 mb-1 uppercase tracking-wider">Titre de la simulation</Text>
                    <Text className="text-base text-gray-900 font-medium">Simulation Vocale: Préparation d'Entretien</Text>
                </div>
                <div className="mb-4 pb-4 border-b border-gray-200">
                    <Text className="text-sm font-semibold text-gray-500 mb-1 uppercase tracking-wider">Heure de début</Text>
                    <Text className="text-base text-gray-900 font-medium">{formattedDate} à {formattedTime}</Text>
                </div>
                <div>
                    <Text className="text-sm font-semibold text-gray-500 mb-1 uppercase tracking-wider">Durée</Text>
                    <Text className="text-base text-gray-900 font-medium">Environ 20 minutes</Text>
                </div>
            </Section>

            <Section className="text-center mb-8 bg-[#e8f5e8] border border-[#4caf50] p-5 rounded-lg">
                <Text className="text-base font-semibold text-gray-900 mb-4">
                    Accès direct à votre simulation
                </Text>
                <Button
                    href={directAccessLink}
                    className="bg-[#00B140] text-white font-medium px-6 py-3 rounded-md text-center inline-block"
                >
                    Commencer la simulation
                </Button>
                <Text className="text-sm text-red-600 mt-4 font-semibold">
                    Ce lien est valide pendant 2 heures et à usage unique.
                </Text>
            </Section>

            <Section className="mb-8">
                <Text className="text-lg font-semibold text-gray-900 mb-3 border-b pb-2">
                    Dernières vérifications :
                </Text>
                <ul className="text-gray-800 text-base pl-5" style={{ listStyleType: 'disc' }}>
                    <li className="mb-2">Microphone fonctionnel</li>
                    <li className="mb-2">Connexion internet stable</li>
                    <li className="mb-2">Environnement calme</li>
                    <li className="mb-2">Navigateur à jour</li>
                </ul>
            </Section>
        </EmailLayout>
    );
};

export default VoiceSimulationReminderEmail;
