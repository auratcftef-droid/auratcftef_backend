import * as React from 'react';
import { Html, Head, Body, Container, Section, Img, Text, Link, Hr, Preview, Tailwind } from '@react-email/components';

interface EmailLayoutProps {
    children: React.ReactNode;
    previewText?: string;
}

export const EmailLayout: React.FC<EmailLayoutProps> = ({ children, previewText }) => {
    const logoUrl = process.env.FRONTEND_URL
        ? `${process.env.FRONTEND_URL}/logo/AURA.CA.png`
        : 'https://defense-aura-ca.vercel.app/logo/AURA.CA.png';

    return (
        <Html lang="fr">
            {previewText && <Preview>{previewText}</Preview>}
            <Tailwind
                config={{
                    theme: {
                        extend: {
                            colors: {
                                primary: '#059669',
                                textDark: '#1A1A1A',
                                textLight: '#64748b',
                                bgLight: '#f5f8f6',
                                borderLight: '#e5e7eb',
                            },
                        },
                    },
                }}
            >
                {/* IMPORTANT: <Head> must be inside <Tailwind> for non-inline styles (responsive/hover) */}
                <Head>
                    <title>AURA Learning Platform</title>
                </Head>
                <Body className="bg-bgLight font-sans m-0 p-0">
                    {/* Keep email styles inline-friendly: avoid responsive/hover variants that can break rendering */}
                    <Container className="max-w-[700px] mx-auto p-6">
                        <div className="bg-white rounded-xl shadow-sm overflow-hidden border border-borderLight/50">
                            {/* Header */}
                            <Section className="px-8 py-6 border-b border-borderLight">
                                <table className="w-full">
                                    <tbody>
                                        <tr>
                                            <td className="w-8 h-8 align-middle pr-3">
                                                <Img
                                                    src={logoUrl}
                                                    width="32"
                                                    height="32"
                                                    alt="AURA"
                                                    className="w-8 h-8 object-contain"
                                                />
                                            </td>
                                            <td className="align-middle">
                                                <Text className="m-0 text-textDark text-xl font-bold tracking-tight">
                                                    AURA Learning
                                                </Text>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </Section>

                            {/* Main Content */}
                            <Section className="px-8 py-10">
                                {children}
                            </Section>

                            {/* Footer */}
                            <Section className="px-8 py-8 border-t border-borderLight bg-[#FAFAFA]">
                                <table className="w-full text-center">
                                    <tbody>
                                        <tr>
                                            <td>
                                                <Text className="m-0 text-xs text-textLight">
                                                    <Link href="#" className="text-textLight underline decoration-transparent">
                                                        Centre d'aide
                                                    </Link>
                                                    {' • '}
                                                    <Link href="#" className="text-textLight underline decoration-transparent">
                                                        Contacter le support
                                                    </Link>
                                                </Text>
                                                <Text className="m-0 mt-4 text-[11px] text-[#94a3b8]">
                                                    © {new Date().getFullYear()} AURA Learning Platform. Tous droits réservés.
                                                </Text>
                                                <Text className="m-0 mt-1 text-[11px] text-[#94a3b8]">
                                                    Ce message a été envoyé automatiquement. Veuillez ne pas y répondre.
                                                </Text>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </Section>
                        </div>
                    </Container>
                </Body>
            </Tailwind>
        </Html>
    );
};

export default EmailLayout;
