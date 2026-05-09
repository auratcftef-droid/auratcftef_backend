import React from 'react';
import { Section, Text, Button, Hr } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface AccountExistsEmailProps {
    firstName: string;
    loginUrl: string;
    resetUrl: string;
}

export const AccountExistsEmail: React.FC<AccountExistsEmailProps> = ({
    firstName,
    loginUrl,
    resetUrl,
}) => {
    return (
        <EmailLayout previewText="Compte déjà existant sur AURA.CA">
            <Section className="mb-6">
                <Text className="text-[#059669] text-xl font-bold mb-4">
                    Bonjour {firstName},
                </Text>
                <Text className="text-gray-800 text-base mb-4 leading-relaxed">
                    Quelqu'un a tenté de créer un nouveau compte sur <strong>AURA.CA</strong> en utilisant cette adresse e-mail.
                </Text>
                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Cependant, un compte est déjà associé à cette adresse. Si c'est vous, vous pouvez vous connecter directement ici :
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <Button
                    href={loginUrl}
                    className="bg-[#059669] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Se connecter
                </Button>
            </Section>

            <Section className="mb-6 text-center">
                <Text className="text-gray-800 text-base m-0">
                    Si vous avez oublié votre mot de passe, vous pouvez le réinitialiser ici :{' '}
                    <Button href={resetUrl} className="text-[#059669] font-medium underline">
                        Réinitialiser mon mot de passe
                    </Button>
                </Text>
            </Section>

            <Hr className="border-[#e2e8f0] my-6" />

            <Section>
                <Text className="text-[#64748b] text-xs m-0 mb-1">
                    Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail en toute sécurité. Votre compte reste sécurisé.
                </Text>
                <Text className="text-[#64748b] text-xs m-0">
                    L'équipe AURA.CA
                </Text>
            </Section>
        </EmailLayout>
    );
};

export default AccountExistsEmail;
