import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface WelcomeEmailProps {
    firstName: string;
    lastName: string;
    loginUrl: string;
}

export const WelcomeEmail: React.FC<WelcomeEmailProps> = ({
    firstName,
    lastName,
    loginUrl,
}) => {
    return (
        <EmailLayout previewText="Bienvenue sur AURA Learning Platform">
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName} {lastName},
                </Text>
                <Text className="text-gray-800 text-base mb-4 leading-relaxed">
                    Bienvenue sur la plateforme AURA Learning ! Nous sommes ravis de vous compter parmi nos étudiants.
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Notre plateforme est conçue pour vous accompagner tout au long de votre parcours d'apprentissage, avec des cours interactifs, des simulations d'examens (TCF/TEF) et des outils de suivi personnalisés.
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Pour commencer, veuillez vous connecter à votre compte et compléter votre profil.
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <Button
                    href={loginUrl}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Se connecter à mon compte
                </Button>
            </Section>

            <Section className="mb-8">
                <Text className="text-lg font-semibold text-gray-900 mb-4 border-b pb-2">
                    Pour garantir la meilleure expérience, veuillez vérifier les points suivants :
                </Text>
                <ul className="text-gray-800 text-base pl-5" style={{ listStyleType: 'disc' }}>
                    <li className="mb-2">Mettez à jour votre profil</li>
                    <li className="mb-2">Découvrez nos cours disponibles</li>
                    <li className="mb-2">Passez un test d'évaluation pour connaître votre niveau</li>
                </ul>
            </Section>
        </EmailLayout>
    );
};

export default WelcomeEmail;
