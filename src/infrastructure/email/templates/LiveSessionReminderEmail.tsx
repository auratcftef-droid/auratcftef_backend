import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface LiveSessionReminderEmailProps {
    firstName: string;
    sessionTitle: string;
    sessionDate?: string;
    sessionTime: string;
    joinUrl: string;
    duration?: number;
}

export const LiveSessionReminderEmail: React.FC<LiveSessionReminderEmailProps> = ({
    firstName,
    sessionTitle,
    sessionDate,
    sessionTime,
    joinUrl,
    duration,
}) => {
    return (
        <EmailLayout previewText={`Rappel : Session en direct "${sessionTitle}"`}>
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Ceci est un petit rappel amical que votre session en direct <strong className="font-semibold text-gray-900">"{sessionTitle}"</strong> commence Bientôt.
                </Text>
            </Section>

            <Section className="bg-[#f8fafc] border border-[#e2e8f0] p-6 mb-8 rounded-lg shadow-sm">
                <ul className="list-none p-0 m-0">
                    <li className="mb-2">
                        <Text className="text-gray-800 m-0 text-base">
                            <strong>Date :</strong> {sessionDate || "Aujourd'hui"}
                        </Text>
                    </li>
                    <li className="mb-2">
                        <Text className="text-gray-800 m-0 text-base">
                            <strong>Heure :</strong> {sessionTime}
                        </Text>
                    </li>
                    {duration && (
                        <li>
                            <Text className="text-gray-800 m-0 text-base">
                                <strong>Durée :</strong> {duration} minutes
                            </Text>
                        </li>
                    )}
                </ul>
            </Section>

            <Section className="text-center mb-6">
                <Button
                    href={joinUrl}
                    className="bg-[#0b5cff] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Rejoindre la classe maintenant
                </Button>
            </Section>
        </EmailLayout>
    );
};

export default LiveSessionReminderEmail;
