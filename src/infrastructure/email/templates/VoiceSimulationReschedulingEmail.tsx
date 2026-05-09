import * as React from 'react';
import { Section, Text, Row, Column } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface VoiceReschedulingData {
    firstName: string;
    email: string;
    scheduledDate: Date;
    voicePreference: string;
    duration: string;
}

export const VoiceSimulationReschedulingEmail = (data: VoiceReschedulingData) => {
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
        <EmailLayout previewText="Confirmation de la reprogrammation de votre simulation vocale">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Nouvelle Réservation
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Votre simulation vocale pour la préparation au TCF/TEF a été reprogrammée avec succès. Vous trouverez ci-dessous les nouveaux détails de votre session.
            </Text>

            {/* Modern Detail Grid */}
            <Section className="border bg-[#FFFBEB] border-[#FDE68A] rounded-xl p-6 mb-8 w-full">
                <table className="w-full">
                    <tbody>
                        <tr>
                            <td className="w-1/3 py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-medium">Nouvelle Date</Text>
                            </td>
                            <td className="w-2/3 py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-bold">{formattedDate}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-medium">Heure</Text>
                            </td>
                            <td className="py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-bold">{formattedTime}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-medium">Durée</Text>
                            </td>
                            <td className="py-3 align-top border-b border-[#FDE68A]/60">
                                <Text className="m-0 text-sm text-[#92400E] font-bold">{data.duration}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-[#92400E] font-medium">Voix choisie</Text>
                            </td>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-[#92400E] font-bold">{parsedVoice}</Text>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </Section>

            <Text className="m-0 font-bold text-textDark text-lg mb-4">
                Ce que vous devez savoir
            </Text>

            <Section className="mb-8">
                {[
                    'Votre ancienne réservation a été automatiquement annulée.',
                    'Assurez-vous d\'être disponible à cette nouvelle date.',
                    'Le lien de connexion vous sera envoyé par email 30 minutes avant le début de la session.'
                ].map((item, index) => (
                    <Row key={index} className="mb-3">
                        <Column className="w-6 align-top">
                            <div className="w-1.5 h-1.5 bg-[#F59E0B] rounded-full mt-2" />
                        </Column>
                        <Column>
                            <Text className="m-0 text-sm text-textDark leading-relaxed">{item}</Text>
                        </Column>
                    </Row>
                ))}
            </Section>
        </EmailLayout>
    );
};

export default VoiceSimulationReschedulingEmail;
