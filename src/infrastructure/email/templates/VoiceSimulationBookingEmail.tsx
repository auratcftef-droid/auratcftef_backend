import * as React from 'react';
import { Section, Text, Row, Column } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface VoiceBookingData {
    firstName: string;
    email: string;
    scheduledDate: Date;
    voicePreference: string;
    duration: string;
}

export const VoiceSimulationBookingEmail = (data: VoiceBookingData) => {
    const scheduledDate = new Date(data.scheduledDate);
    const formattedDate = scheduledDate.toLocaleDateString('fr-FR', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const formattedTime = scheduledDate.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit'
    });

    const parsedVoice = data.voicePreference === 'MALE' || data.voicePreference?.includes('Masculine') ? 'Masculine' : 'Féminine';

    return (
        <EmailLayout previewText="Confirmation de votre simulation vocale TCF/TEF">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Confirmation de réservation
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Votre simulation vocale pour la préparation au TCF/TEF a été confirmée avec succès. Vous trouverez ci-dessous les détails de votre session.
            </Text>

            {/* Modern Detail Grid */}
            <Section className="border bg-[#F8FAFC] border-borderLight rounded-xl p-6 mb-8 w-full">
                <table className="w-full">
                    <tbody>
                        <tr>
                            <td className="w-1/3 py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textLight font-medium">Date</Text>
                            </td>
                            <td className="w-2/3 py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textDark font-bold">{formattedDate}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textLight font-medium">Heure</Text>
                            </td>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textDark font-bold">{formattedTime}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textLight font-medium">Durée</Text>
                            </td>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textDark font-bold">{data.duration}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-textLight font-medium">Voix choisie</Text>
                            </td>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-textDark font-bold">{parsedVoice}</Text>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </Section>

            <Text className="m-0 font-bold text-textDark text-lg mb-4">
                Ce qui vous attend
            </Text>

            <Section className="mb-8">
                {[
                    'Entretien oral interactif avec IA',
                    'Questions adaptées à votre niveau',
                    'Évaluation complète de vos compétences',
                    'Rapport détaillé avec scores et corrections envoyé par e-mail'
                ].map((item, index) => (
                    <Row key={index} className="mb-3">
                        <Column className="w-6 align-top">
                            <div className="w-1.5 h-1.5 bg-primary rounded-full mt-2" />
                        </Column>
                        <Column>
                            <Text className="m-0 text-sm text-textDark leading-relaxed">{item}</Text>
                        </Column>
                    </Row>
                ))}
            </Section>

            <Section className="bg-[#ECFDF5] border border-[#a7f3d0] rounded-lg p-5">
                <Text className="m-0 text-sm text-[#065f46] leading-relaxed">
                    <strong className="block mb-2 font-bold mb-1">Rappel important :</strong>
                    La simulation aura lieu directement sur la plateforme étudiante AURA. Vous recevrez un e-mail avec le lien d'accès exact 30 minutes avant le début de la session.
                </Text>
            </Section>
        </EmailLayout>
    );
};

export default VoiceSimulationBookingEmail;
