export interface VoiceSettings {
    provider: 'azure' | '11labs' | 'openai' | 'vapi';
    voiceId: string;
    speed?: number;
    pitch?: number;
    stability?: number;
    similarityBoost?: number;
}

export interface VoiceOption {
    id: string;
    name: string;
    gender: 'MALE' | 'FEMALE';
    accent: 'FRANCE' | 'QUEBEC' | 'BELGIUM';
    description: string;
    voiceId: string;
    assistantId: string;
    quality?: 'HIGH' | 'MEDIUM' | 'LOW';
    voiceSettings: VoiceSettings;
}

export class VapiVoiceManager {
    private static _voiceOptions: VoiceOption[] | null = null;

    public static getVoiceOptions(): VoiceOption[] {
        if (!this._voiceOptions) {
            this._voiceOptions = this.buildVoiceOptions();
        }
        return this._voiceOptions;
    }

    public static getVoiceById(voiceId: string): VoiceOption | undefined {
        return this.getVoiceOptions().find(v => v.id === voiceId || v.voiceId === voiceId);
    }

    public static getTranscriberConfig(language: string = 'fr', accent: 'FRANCE' | 'QUEBEC' | 'BELGIUM' = 'FRANCE') {
        // Increased endpointing to 700ms to allow users time to think without being cut off
        let model = "nova-2";
        if (accent === 'QUEBEC') model = "nova-2-general"; // Deepgram's nova-2 handles Quebec well, but general might be safer

        return {
            provider: "deepgram",
            model: model,
            language: language,
            smartFormat: true,
            endpointing: 700, // Fixed the 300ms aggressive cutoff
            punctuate: true,
            diarize: false
        };
    }

    private static buildVoiceOptions(): VoiceOption[] {
        const getAssistantId = (voiceId: string, defaultId: string): string => {
            const envKey = `VAPI_ASSISTANT_ID_${voiceId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
            return process.env[envKey] || defaultId;
        };

        return [
            {
                id: 'france_male_1',
                name: 'Henri (France)',
                gender: 'MALE',
                accent: 'FRANCE',
                description: 'Voix masculine française, claire et rassurante',
                voiceId: 'fr-FR-HenriNeural',
                assistantId: getAssistantId('france_male_1', '5f235a16-75f4-44fd-99af-494f02f38c70'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-FR-HenriNeural' }
            },
            {
                id: 'france_male_2',
                name: 'Alain (France)',
                gender: 'MALE',
                accent: 'FRANCE',
                description: 'Voix masculine française, professionnelle et posée',
                voiceId: 'fr-FR-AlainNeural',
                assistantId: getAssistantId('france_male_2', 'ed8da065-10f0-47dd-b3e8-3c1c11e674a3'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-FR-AlainNeural' }
            },
            {
                id: 'france_female_1',
                name: 'Denise (France)',
                gender: 'FEMALE',
                accent: 'FRANCE',
                description: 'Voix féminine française, chaleureuse et professionnelle',
                voiceId: 'fr-FR-DeniseNeural',
                assistantId: getAssistantId('france_female_1', 'a4dd78e3-d879-4565-a812-d1aec2833f14'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-FR-DeniseNeural' }
            },
            {
                id: 'quebec_male_1',
                name: 'Antoine (Québec)',
                gender: 'MALE',
                accent: 'QUEBEC',
                description: 'Voix masculine québécoise, authentique et chaleureuse',
                voiceId: 'fr-CA-AntoineNeural',
                assistantId: getAssistantId('quebec_male_1', 'd5f543de-caf2-4d05-885d-415b41b9d7b4'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-CA-AntoineNeural' }
            },
            {
                id: 'quebec_male_2',
                name: 'Jean (Québec)',
                gender: 'MALE',
                accent: 'QUEBEC',
                description: 'Voix masculine québécoise, dynamique et engageante',
                voiceId: 'fr-CA-JeanNeural',
                assistantId: getAssistantId('quebec_male_2', '11e99255-78bf-4447-be17-0975c205a291'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-CA-JeanNeural' }
            },
            {
                id: 'quebec_female_1',
                name: 'Sylvie (Québec)',
                gender: 'FEMALE',
                accent: 'QUEBEC',
                description: 'Voix féminine québécoise, moderne et accessible',
                voiceId: 'fr-CA-SylvieNeural',
                assistantId: getAssistantId('quebec_female_1', 'bcd10eed-b855-480b-99e7-ee31fc7dab4c'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-CA-SylvieNeural' }
            },
            {
                id: 'belgium_male_1',
                name: 'Gerard (Belgique)',
                gender: 'MALE',
                accent: 'BELGIUM',
                description: 'Voix masculine belge, sophistiquée et articulée',
                voiceId: 'fr-BE-GerardNeural',
                assistantId: getAssistantId('belgium_male_1', '5a00661f-b2ad-44c5-99f2-9bcc357b30c8'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-BE-GerardNeural' }
            },
            {
                id: 'belgium_female_1',
                name: 'Charline (Belgique)',
                gender: 'FEMALE',
                accent: 'BELGIUM',
                description: 'Voix féminine belge, élégante et précise',
                voiceId: 'fr-BE-CharlineNeural',
                assistantId: getAssistantId('belgium_female_1', 'bbcbc047-fa88-4f88-aa11-1496762099fc'),
                quality: 'HIGH',
                voiceSettings: { provider: 'azure', voiceId: 'fr-BE-CharlineNeural' }
            }
        ];
    }
}
