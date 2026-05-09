import React from 'react';
import { Section, Text } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface PasswordResetEmailProps {
    code: string;
    firstName?: string;
    lang?: 'fr' | 'en';
}

export const PasswordResetEmail: React.FC<PasswordResetEmailProps> = ({
    code,
    firstName,
    lang = 'fr',
}) => {
    const isFr = lang !== 'en';

    const greetingText = firstName
        ? (isFr ? `Bonjour ${firstName},` : `Hello ${firstName},`)
        : (isFr ? 'Bonjour,' : 'Hello,');

    const previewText = isFr
        ? "Code de réinitialisation de votre mot de passe"
        : "Your password reset code";

    return (
        <EmailLayout previewText={previewText}>
            <Section className="text-center mb-6">
                <Text className="text-2xl font-bold text-[#00B140] m-0">
                    {isFr ? 'Réinitialisation de mot de passe' : 'Password Reset'}
                </Text>
            </Section>

            <Section className="mb-6">
                <Text className="text-gray-800 text-lg font-semibold mb-4 text-center">
                    {greetingText}
                </Text>
                <Text className="text-gray-800 text-base mb-4 leading-relaxed text-center">
                    {isFr
                        ? 'Vous avez demandé à réinitialiser votre mot de passe pour votre compte AURA.CA.'
                        : 'You requested to reset your password for your AURA.CA account.'}
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed text-center">
                    {isFr
                        ? 'Utilisez le code suivant pour réinitialiser votre mot de passe :'
                        : 'Use the following code to reset your password:'}
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <div className="inline-block bg-[#f0f9f4] border-2 border-[#00B140] rounded-lg px-8 py-5">
                    <Text className="font-mono text-3xl font-bold tracking-[0.5em] text-[#00B140] m-0 ml-[0.25em]">
                        {code}
                    </Text>
                </div>
            </Section>

            <Section className="bg-[#fff3cd] border-l-4 border-[#ffc107] p-4 mb-6 rounded-r-md">
                <Text className="text-[#856404] text-sm m-0 leading-relaxed">
                    <strong className="font-semibold block mb-1">{isFr ? 'Important :' : 'Important:'}</strong>
                    {isFr
                        ? "Ce code expire dans 15 minutes. Ne partagez jamais ce code. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail."
                        : "This code expires in 15 minutes. Never share this code. If you did not request this, please ignore this email."}
                </Text>
            </Section>

            <Section className="text-center mt-6">
                <Text className="text-gray-500 text-sm">
                    {isFr ? "Besoin d'aide ? Contactez notre équipe support." : "Need help? Contact our support team."}
                </Text>
            </Section>
        </EmailLayout>
    );
};

export default PasswordResetEmail;
