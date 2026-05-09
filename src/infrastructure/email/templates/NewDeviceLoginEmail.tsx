import React from 'react';
import { Section, Text, Button, Hr } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface NewDeviceLoginEmailProps {
    firstName: string;
    os: string;
    browser: string;
    time: string;
    currentDeviceCount: number;
    maxDeviceCount: number;
    resetPasswordUrl: string;
}

export const NewDeviceLoginEmail: React.FC<NewDeviceLoginEmailProps> = ({
    firstName,
    os,
    browser,
    time,
    currentDeviceCount,
    maxDeviceCount,
    resetPasswordUrl,
}) => {
    const isLimitReached = currentDeviceCount >= maxDeviceCount;

    return (
        <EmailLayout previewText="Alerte de sécurité : Nouvelle connexion détectée">
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Nous avons détecté une connexion à votre compte AURA à partir d'un <strong>nouvel appareil ou navigateur</strong> que vous n'avez pas utilisé récemment.
                </Text>
            </Section>

            <Section className="bg-[#f8fafc] border border-[#e2e8f0] p-6 mb-6 rounded-lg text-left shadow-sm">
                <Text className="text-gray-900 font-semibold m-0 mb-4 text-sm uppercase tracking-wider">
                    Détails de la connexion
                </Text>
                <ul className="list-none p-0 m-0">
                    <li className="mb-2">
                        <Text className="text-gray-800 m-0 text-sm">
                            <strong className="text-gray-600">Système d'exploitation :</strong> {os}
                        </Text>
                    </li>
                    <li className="mb-2">
                        <Text className="text-gray-800 m-0 text-sm">
                            <strong className="text-gray-600">Navigateur :</strong> {browser}
                        </Text>
                    </li>
                    <li>
                        <Text className="text-gray-800 m-0 text-sm">
                            <strong className="text-gray-600">Heure :</strong> {time}
                        </Text>
                    </li>
                </ul>
            </Section>

            <Section className={`border p-4 mb-8 rounded-md ${isLimitReached ? 'bg-[#fef2f2] border-[#fecaca]' : 'bg-[#f0fdfa] border-[#ccfbf1]'}`}>
                <Text className={`font-semibold m-0 mb-2 ${isLimitReached ? 'text-[#ef4444]' : 'text-[#0d9488]'}`}>
                    Utilisation des appareils
                </Text>
                <Text className="text-gray-800 text-sm m-0">
                    Vous utilisez actuellement <strong>{currentDeviceCount}</strong> appareil{currentDeviceCount > 1 ? 's' : ''} sur les <strong>{maxDeviceCount}</strong> autorisés par votre abonnement.
                </Text>
                {isLimitReached && (
                    <Text className="text-[#ef4444] text-sm mt-2 m-0 mt-2 font-medium">
                        Attention : Vous avez atteint la limite d'appareils de votre abonnement. Si vous vous connectez sur un autre appareil, une session existante pourra être déconnectée.
                    </Text>
                )}
            </Section>

            <Hr className="border-[#e2e8f0] my-6" />

            <Section className="mb-6">
                <Text className="text-gray-900 font-semibold mb-3 text-base">
                    Était-ce vous ?
                </Text>
                <Text className="text-gray-800 text-sm leading-relaxed mb-4">
                    Si vous êtes à l'origine de cette connexion, vous pouvez ignorer cet e-mail en toute sécurité.
                </Text>
                <Text className="text-gray-800 text-sm leading-relaxed mb-6">
                    <strong>Si vous ne reconnaissez pas cette activité</strong>, quelqu'un d'autre a peut-être accédé à votre compte. Veuillez modifier votre mot de passe immédiatement pour sécuriser votre compte.
                </Text>
            </Section>

            <Section className="text-center mb-6">
                <Button
                    href={resetPasswordUrl}
                    className="bg-white border-2 border-[#ef4444] text-[#ef4444] font-bold px-6 py-3 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Sécuriser mon compte
                </Button>
            </Section>
        </EmailLayout>
    );
};

export default NewDeviceLoginEmail;
