import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface CourseEnrollmentEmailProps {
    firstName: string;
    courseName: string;
    courseUrl: string;
    instructorName: string;
}

export const CourseEnrollmentEmail: React.FC<CourseEnrollmentEmailProps> = ({
    firstName,
    courseName,
    courseUrl,
    instructorName,
}) => {
    return (
        <EmailLayout previewText={`Inscription confirmée : ${courseName}`}>
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Félicitations ! Vous êtes maintenant inscrit(e) au cours <strong className="font-semibold text-gray-900">"{courseName}"</strong> dispensé par {instructorName}.
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Vous pouvez accéder au contenu du cours, aux ressources et aux exercices dès maintenant depuis votre tableau de bord étudiant.
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <Button
                    href={courseUrl}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Accéder au cours
                </Button>
            </Section>

            <Section className="mb-8">
                <Text className="text-lg font-semibold text-gray-900 mb-4 border-b pb-2">
                    Pour tirer le meilleur parti de votre apprentissage :
                </Text>
                <ul className="text-gray-800 text-base pl-5" style={{ listStyleType: 'disc' }}>
                    <li className="mb-2">Consultez le plan du cours</li>
                    <li className="mb-2">Préparez vos questions pour les sessions en direct (le cas échéant)</li>
                    <li className="mb-2">Complétez les premiers modules à votre rythme</li>
                </ul>
            </Section>
        </EmailLayout>
    );
};

export default CourseEnrollmentEmail;
