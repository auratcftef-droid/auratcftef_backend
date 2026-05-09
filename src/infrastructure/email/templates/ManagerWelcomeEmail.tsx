import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface ManagerWelcomeEmailProps {
    firstName: string;
    lastName: string;
    loginUrl: string;
    temporaryPassword?: string;
}

export const ManagerWelcomeEmail: React.FC<ManagerWelcomeEmailProps> = ({
    firstName,
    lastName,
    loginUrl,
    temporaryPassword,
}) => {
    return (
        <EmailLayout previewText="Vos accès Manager AURA Learning Platform">
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName} {lastName},
                </Text>
                <Text className="text-gray-800 text-base mb-4 leading-relaxed">
                    Votre compte Manager a été créé avec succès sur la plateforme AURA Learning.
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    En tant que manager, vous avez accès à un tableau de bord dédié pour animer des classes, suivre la progression de vos étudiants, et évaluer les simulations d'expression orale.
                </Text>
            </Section>

            {temporaryPassword && (
                <Section className="bg-[#f8fafc] border-l-4 border-[#0ea5e9] p-4 mb-6 rounded-r-md">
                    <Text className="text-gray-900 font-semibold m-0 mb-2">
                        Vos identifiants de connexion :
                    </Text>
                    <Text className="text-gray-800 text-sm m-0 mb-1">
                        <strong>Email:</strong> (votre adresse e-mail actuelle)
                    </Text>
                    <Text className="text-gray-800 text-sm m-0">
                        <strong>Mot de passe temporaire:</strong>{' '}
                        <span className="font-mono bg-[#e2e8f0] px-2 py-1 rounded">
                            {temporaryPassword}
                        </span>
                    </Text>
                </Section>
            )}

            {temporaryPassword && (
                <Section className="mb-6 text-center">
                    <Text className="text-[#ef4444] text-sm font-semibold m-0">
                        ⚠️ Pour des raisons de sécurité, veuillez changer votre mot de passe dès votre première connexion.
                    </Text>
                </Section>
            )}

            <Section className="text-center mb-8">
                <Button
                    href={loginUrl}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Se connecter au portail Manager
                </Button>
            </Section>

            <Section className="mb-8">
                <Text className="text-lg font-semibold text-gray-900 mb-4 border-b pb-2">
                    Pour bien démarrer :
                </Text>
                <ul className="text-gray-800 text-base pl-5" style={{ listStyleType: 'disc' }}>
                    <li className="mb-2">Configurez votre profil professionnel</li>
                    <li className="mb-2">Consultez les guides d'utilisation de la plateforme manager</li>
                    {temporaryPassword && <li className="mb-2">Changez votre mot de passe temporaire</li>}
                </ul>
            </Section>
        </EmailLayout>
    );
};

export default ManagerWelcomeEmail;
