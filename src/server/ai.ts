import { GoogleGenAI } from '@google/genai';

export interface WasteIdentificationResult {
  configured: true;
  wasteTypeSlug: string;
  wasteTypeName: string;
  isAgriculturalWaste: boolean;
  visibleCondition: string;
  visibleContamination: string;
  disclaimer: string;
}

export interface WasteIdentificationUnconfigured {
  configured: false;
  error: string;
}

const VALID_SLUGS = [
  'paddy_straw',
  'wheat_straw',
  'sugarcane_trash',
  'cotton_stalks',
  'maize_stover',
  'other_crop_waste',
  'not_agricultural_waste',
] as const;

export function getAiApiKey(): string | null {
  const raw = process.env.AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim() || '';
  if (!raw || raw === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return raw;
}

export async function identifyAgriculturalWaste(
  base64Image: string,
  mimeType: string,
): Promise<WasteIdentificationResult | WasteIdentificationUnconfigured> {
  const apiKey = getAiApiKey();
  if (!apiKey) {
    return {
      configured: false,
      error: 'AI service is not configured. Please select the waste type manually.',
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const systemInstruction = `You are an agricultural crop-residue visual classifier.
Examine the uploaded photograph and identify ONLY:
1. Whether the photo shows agricultural crop waste / residue.
2. The crop waste type slug (prefer 'paddy_straw' if it is rice/paddy straw, or the closest match from the enum).
3. Objective visible condition ONLY (e.g., "Appears dry and golden, loosely bundled", "Appears damp or darkened", "Loose scattered straw").
4. Visible contamination ONLY (e.g., "No obvious contamination visible", "Visible mud/soil patches", "Visible plastic or debris").

STRICT PROHIBITIONS:
- NEVER estimate, guess, or mention price, market value, moisture percentage, weight, tonnage, or quantity.
- Keep visibleCondition and visibleContamination concise, factual, and strictly visual.`;

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction: systemInstruction,
    input: [
      {
        type: 'image',
        mime_type: mimeType,
        data: base64Image,
      },
      {
        type: 'text',
        text: 'Identify the agricultural waste type and visible condition from this photo.',
      },
    ],
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          wasteTypeSlug: {
            type: 'string',
            enum: [...VALID_SLUGS],
            description: 'Closest agricultural waste slug.',
          },
          wasteTypeName: {
            type: 'string',
            description: 'Human-readable waste type name, e.g. Paddy Straw.',
          },
          isAgriculturalWaste: {
            type: 'boolean',
            description: 'True if image shows agricultural waste or crop residue.',
          },
          visibleCondition: {
            type: 'string',
            description: 'Visual condition only (dry/wet appearance, stacking). No numbers, weights, or prices.',
          },
          visibleContamination: {
            type: 'string',
            description: 'Any visible soil, mud, plastic, or debris.',
          },
        },
        required: [
          'wasteTypeSlug',
          'wasteTypeName',
          'isAgriculturalWaste',
          'visibleCondition',
          'visibleContamination',
        ],
      },
    },
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('AI service returned an empty response. Please select the waste type manually.');
  }

  const parsed = JSON.parse(rawText) as {
    wasteTypeSlug: string;
    wasteTypeName: string;
    isAgriculturalWaste: boolean;
    visibleCondition: string;
    visibleContamination: string;
  };

  return {
    configured: true,
    wasteTypeSlug: VALID_SLUGS.includes(parsed.wasteTypeSlug as (typeof VALID_SLUGS)[number])
      ? parsed.wasteTypeSlug
      : 'other_crop_waste',
    wasteTypeName: String(parsed.wasteTypeName || 'Unknown'),
    isAgriculturalWaste: Boolean(parsed.isAgriculturalWaste),
    visibleCondition: String(parsed.visibleCondition || 'Visual condition unclear'),
    visibleContamination: String(parsed.visibleContamination || 'None noted'),
    disclaimer: 'Visual estimate only, not a measurement',
  };
}
