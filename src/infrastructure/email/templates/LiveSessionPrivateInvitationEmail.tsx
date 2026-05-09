import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface LiveSessionPrivateInvitationEmailProps {
    firstName: string;
    instructorName?: string;
    date: string;
    time: string;
    meetingLink: string;
    topic?: string;
}

export const LiveSessionPrivateInvitationEmail: React.FC<LiveSessionPrivateInvitationEmailProps> = ({
    firstName,
    instructorName = "votre instructeur",
    date,
    time,
    meetingLink,
    topic,
}) => {
    return (
        <EmailLayout previewText="Invitation : Votre session de tutorat 1-on-1">
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Vous êtes invité(e) à une session de tutorat privée (1-on-1) avec {instructorName}. Cette session personnalisée est une excellente opportunité pour poser vos questions et approfondir certains sujets.
                </Text>
            </Section>

            <Section className="bg-[#f8fafc] border-l-4 border-[#0ea5e9] p-4 mb-8 rounded-r-md">
                <Text className="text-gray-900 font-semibold m-0 mb-3 text-lg">
                    Détails de la session
                </Text>

                {topic && (
                    <Text className="text-gray-800 text-sm m-0 mb-2">
                        <strong>Sujet :</strong> {topic}
                    </Text>
                )}
                <Text className="text-gray-800 text-sm m-0 mb-2">
                    <strong>Date :</strong> {date}
                </Text>
                <Text className="text-gray-800 text-sm m-0">
                    <strong>Heure :</strong> {time}
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <Button
                    href={meetingLink}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Rejoindre la session
                </Button>
            </Section>

            <Section className="bg-[#fff3cd] border border-[#ffeeba] p-4 rounded-md">
                <Text className="text-[#856404] text-sm m-0 text-center">
                    Assurez-vous d'avoir une connexion internet stable et d'être dans un environnement calme avant de rejoindre la session.
                </Text>
            </Section>
        </EmailLayout>
    );
};

export default LiveSessionPrivateInvitationEmail;
