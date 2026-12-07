import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { INITIAL_DB_STATE } from './src/data/seedData';
import type { CrmDatabaseState } from './src/types/crm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const DATA_DIR = path.resolve(__dirname, 'data');
const DB_FILE = path.resolve(DATA_DIR, 'orane-db.json');

function ensureDataStore(): CrmDatabaseState {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(INITIAL_DB_STATE, null, 2), 'utf-8');
    return INITIAL_DB_STATE;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as CrmDatabaseState;
    if (!parsed || !Array.isArray(parsed.companies) || !Array.isArray(parsed.opportunities)) {
      throw new Error('Invalid DB structure');
    }
    return parsed;
  } catch {
    fs.writeFileSync(DB_FILE, JSON.stringify(INITIAL_DB_STATE, null, 2), 'utf-8');
    return INITIAL_DB_STATE;
  }
}

function writeDataStore(state: CrmDatabaseState): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const resolved = path.resolve(DB_FILE);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid storage path');
  }
  fs.writeFileSync(resolved, JSON.stringify(state, null, 2), 'utf-8');
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractJsonBlock<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    const match = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/(\{[\s\S]*\})/);
    if (match && match[1]) {
      try {
        return JSON.parse(match[1]) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

const ORANE_CONTEXT_PROMPT = `
You are an enterprise sales strategist for Orane Consulting (SAP Gold Partner established in 2009, 350+ professionals across India, Middle East, Africa, Europe, and Southeast Asia).
Orane sells business outcomes and enterprise transformation—never manpower or staffing.
Core Orane services:
1. SAP ERP Implementation and Support
2. SAP SuccessFactors
3. SAP S/4HANA
4. RISE with SAP
5. GROW with SAP
6. SAP Analytics Cloud
7. Business Intelligence and Analytics
8. Vendor Invoice Management
9. Application Management Services
10. Offshore Support
11. Cloud Transformation
12. Enterprise AI Solutions

Critical integrity rules:
- NEVER fabricate real company revenue numbers, employee names, emails, or verified facts.
- Clearly distinguish verified facts from AI-generated strategic hypotheses.
- Position every recommendation in terms of business outcomes (working capital, close speed, TCO, compliance, operational resilience, ROI).
`;

async function startServer() {
  ensureDataStore();

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Persistence APIs
  app.get('/api/state', (_req, res) => {
    try {
      const state = ensureDataStore();
      res.json(state);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load persisted CRM state.' });
    }
  });

  app.put('/api/state', (req, res) => {
    try {
      const body = req.body as CrmDatabaseState;
      if (
        !body ||
        !Array.isArray(body.companies) ||
        !Array.isArray(body.leads) ||
        !Array.isArray(body.opportunities) ||
        !Array.isArray(body.contracts) ||
        !body.settings
      ) {
        res.status(400).json({ error: 'Invalid CRM state payload.' });
        return;
      }
      writeDataStore(body);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to save CRM state.' });
    }
  });

  app.post('/api/reset', (_req, res) => {
    try {
      writeDataStore(INITIAL_DB_STATE);
      res.json(INITIAL_DB_STATE);
    } catch {
      res.status(500).json({ error: 'Failed to reset demonstration dataset.' });
    }
  });

  // 1. AI Lead Discovery — HUNT
  app.post('/api/ai/lead-qualify', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server. Configure GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    try {
      const input = req.body as Record<string, unknown>;
      const prompt = `
Analyze the following target enterprise profile for Orane Consulting and generate an AI-assisted lead qualification hypothesis.
Target Criteria:
- Company Name / Hint: ${String(input.companyName || 'Unspecified Target Enterprise')}
- Country / Geography: ${String(input.country || 'India')} (${String(input.geography || 'India')})
- Industry: ${String(input.industry || 'Manufacturing')}
- Company Size / Employees: ${String(input.companySize || 'Large Enterprise')} (~${String(input.employeeCount || 1500)} employees)
- Revenue Range: ${String(input.revenueRange || 'Unspecified')}
- Existing ERP: ${String(input.existingErp || 'Unknown')}
- Existing HCM: ${String(input.existingHcm || 'Unknown')}
- Technology Requirements: ${String(input.technologyRequirements || 'None specified')}
- Digital Transformation Goals: ${String(input.digitalRequirements || 'None specified')}

IMPORTANT: Do not fabricate real executive names, emails, or confidential financials. Frame strategic insights as AI-generated hypotheses based on industry benchmarks and provided inputs. Return valid JSON matching the schema.
`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              companyProfileSummary: { type: Type.STRING },
              headquarters: { type: Type.STRING },
              estimatedCompanySize: { type: Type.STRING },
              businessChallenges: { type: Type.ARRAY, items: { type: Type.STRING } },
              transformationOpportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
              potentialSapRequirements: { type: Type.ARRAY, items: { type: Type.STRING } },
              relevantOraneSolutions: { type: Type.ARRAY, items: { type: Type.STRING } },
              factors: {
                type: Type.OBJECT,
                properties: {
                  companyIndustryFit: { type: Type.NUMBER },
                  solutionRelevance: { type: Type.NUMBER },
                  buyingIntent: { type: Type.NUMBER },
                  budgetPotential: { type: Type.NUMBER },
                  decisionMakerAccess: { type: Type.NUMBER },
                },
              },
              recommendedNextAction: { type: Type.STRING },
              estimatedValueInr: { type: Type.NUMBER },
            },
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}');
      res.json({ result: parsed, isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gemini lead qualification failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 2. Account Intelligence Pursuit Strategy (with optional Google Search grounding for non-demo companies)
  app.post('/api/ai/account-strategy', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { account, useWebGrounding } = req.body as {
        account: Record<string, unknown>;
        useWebGrounding?: boolean;
      };

      const isDemo = account.dataOrigin === 'demonstration' || String(account.name || '').includes('(Demo)');
      const shouldGround = Boolean(useWebGrounding) && !isDemo;

      const prompt = `
Create an actionable enterprise Account Pursuit Strategy for Orane Consulting targeting:
Company: ${String(account.name)}
Geography: ${String(account.geography)} (${String(account.country)})
Industry: ${String(account.industry)}
Existing ERP: ${String(account.existingErp)}
Existing HCM: ${String(account.existingHcm)}
Pain Points: ${JSON.stringify(account.painPoints || [])}
Expansion Plans: ${String(account.expansionPlans || '')}
Data Origin: ${String(account.dataOrigin || 'demonstration')}

Answer all 6 questions clearly as JSON with keys:
{
  "whyTarget": string,
  "problemsSolved": string[],
  "solutionsToPosition": string[],
  "stakeholdersToApproach": string[],
  "initialConversation": string,
  "informationToVerify": string[]
}
${shouldGround ? 'Use Google Search to check public recent initiatives or expansion news if available, and list verification gaps honestly.' : 'Since this is a demonstration/CRM record, do not invent external news; base recommendations on the recorded account attributes and explicitly flag what must be verified.'}
`;

      if (shouldGround) {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            systemInstruction: ORANE_CONTEXT_PROMPT,
            tools: [{ googleSearch: {} }],
          },
        });

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const sources = chunks
          .map((c) => c.web)
          .filter((w): w is { uri: string; title: string } => Boolean(w && w.uri))
          .map((w) => ({ title: w.title || w.uri, uri: w.uri }));

        const parsed = extractJsonBlock(response.text || '{}', {
          whyTarget: response.text || 'Strategic SAP transformation alignment.',
          problemsSolved: ['ERP modernization & process visibility'],
          solutionsToPosition: ['SAP S/4HANA', 'RISE with SAP'],
          stakeholdersToApproach: ['CFO', 'CIO'],
          initialConversation: 'Focus on measurable financial close and operational resilience.',
          informationToVerify: ['Confirm current SAP license tier and renewal timeline'],
        });

        res.json({ result: { ...parsed, sources }, isAiGenerated: true });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              whyTarget: { type: Type.STRING },
              problemsSolved: { type: Type.ARRAY, items: { type: Type.STRING } },
              solutionsToPosition: { type: Type.ARRAY, items: { type: Type.STRING } },
              stakeholdersToApproach: { type: Type.ARRAY, items: { type: Type.STRING } },
              initialConversation: { type: Type.STRING },
              informationToVerify: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}');
      res.json({ result: { ...parsed, sources: [] }, isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Account strategy generation failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 3. AI Solution Advisor — ADVISE
  app.post('/api/ai/solution-advisor', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { problemDescription, industry, geography } = req.body as {
        problemDescription: string;
        industry?: string;
        geography?: string;
      };

      const prompt = `
Customer Business Challenge:
"${problemDescription}"
Context: Industry = ${industry || 'Cross-Industry'}, Geography = ${geography || 'Global'}

Map this challenge to Orane Consulting's core solutions (SAP S/4HANA, RISE with SAP, GROW with SAP, SAP SuccessFactors, SAP Analytics Cloud, Vendor Invoice Management, Application Management Services, Offshore Support, Cloud Transformation, Business Intelligence and Analytics, SAP ERP Implementation and Support, Enterprise AI Solutions).
Position everything in measurable business terms (working capital, TCO, cycle time, compliance, margin visibility), not purely technical features.
`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              problemAssessment: { type: Type.STRING },
              primarySolution: { type: Type.STRING },
              supportingSolutions: { type: Type.ARRAY, items: { type: Type.STRING } },
              financialOperationalBenefits: { type: Type.ARRAY, items: { type: Type.STRING } },
              implementationConsiderations: { type: Type.ARRAY, items: { type: Type.STRING } },
              roiDrivers: { type: Type.ARRAY, items: { type: Type.STRING } },
              discoveryQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
              likelyObjections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    objection: { type: Type.STRING },
                    suggestedResponse: { type: Type.STRING },
                  },
                },
              },
              recommendedNextAction: { type: Type.STRING },
            },
          },
        },
      });

      res.json({ result: JSON.parse(response.text || '{}'), isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Solution recommendation failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 4. AI Outreach Generator
  app.post('/api/ai/outreach', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { companyName, industry, designation, service, geography, channel, tone, objective, contextNotes } =
        req.body as Record<string, string>;

      const prompt = `
Generate a personalised B2B enterprise sales communication for Orane Consulting.
Target Company: ${companyName}
Industry: ${industry}
Stakeholder Designation: ${designation}
Orane Service Offering: ${service}
Geography: ${geography}
Communication Format / Channel: ${channel}
Tone: ${tone}
Outreach Objective: ${objective}
Additional Account Context: ${contextNotes || 'Focus on measurable business outcomes, cost optimization, operational efficiency, and ROI.'}

Keep it crisp, executive-ready, and focused on business outcomes rather than staffing. Return JSON with subject (if applicable) and content.
`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: { type: Type.STRING },
              content: { type: Type.STRING },
              keyValueAngles: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
          },
        },
      });

      res.json({ result: JSON.parse(response.text || '{}'), isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Outreach generation failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 5. AI Account Growth — GROW
  app.post('/api/ai/account-growth', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { account } = req.body as { account: Record<string, unknown> };
      const prompt = `
Analyze this existing Orane Consulting customer and build an Account Growth & Cross-Sell / Upsell Plan.
Account: ${String(account.name)}
Industry: ${String(account.industry)}, Geography: ${String(account.geography)}
Purchased Orane Services: ${JSON.stringify(account.purchasedServices || [])}
Existing ERP/HCM: ${String(account.existingErp)} / ${String(account.existingHcm)}
Recorded Pain Points: ${JSON.stringify(account.painPoints || [])}
Expansion Plans: ${String(account.expansionPlans || '')}

Identify concrete upsell/cross-sell opportunities (Cloud migration, SuccessFactors, Enterprise AI, Analytics, VIM, AMS, or new business units).
`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              potentialAdditionalSolutions: { type: Type.ARRAY, items: { type: Type.STRING } },
              businessJustification: { type: Type.STRING },
              estimatedOpportunityValueInr: { type: Type.NUMBER },
              relevantDecisionMakers: { type: Type.ARRAY, items: { type: Type.STRING } },
              engagementStrategy: { type: Type.STRING },
              suggestedActions: { type: Type.ARRAY, items: { type: Type.STRING } },
              expansionUnits: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
          },
        },
      });

      res.json({ result: JSON.parse(response.text || '{}'), isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Account growth analysis failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 6. AI Customer Retention & QBR Plan — RETAIN
  app.post('/api/ai/retention-plan', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { contract, health } = req.body as {
        contract: Record<string, unknown>;
        health: Record<string, unknown>;
      };

      const prompt = `
Generate a Customer Retention, Escalation Recovery, and QBR Plan for:
Customer: ${String(contract.companyName)} (${String(contract.industry)}, ${String(contract.geography)})
Services Covered: ${JSON.stringify(contract.servicesCovered || [])}
ACV (INR): ${String(contract.annualContractValueInr)}
Contract Expiry: ${String(contract.expiryDate)} (${String(health.daysToRenewal)} days remaining)
Calculated Health Score: ${String(health.score)}/100 (${String(health.status)})
Satisfaction: ${String(contract.satisfactionScore)}/100, Outstanding Issues: ${String(contract.outstandingIssues)}, Delivery Escalations: ${String(contract.deliveryEscalations)}
Notes: ${String(contract.notes || '')}
`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
              escalationPlan: { type: Type.STRING },
              qbrOutline: { type: Type.ARRAY, items: { type: Type.STRING } },
              meetingSummary: { type: Type.STRING },
            },
          },
        },
      });

      res.json({ result: JSON.parse(response.text || '{}'), isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Retention plan generation failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // 7. AI Sales Copilot
  app.post('/api/ai/copilot', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_KEY_MISSING',
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const { question, history, crmSummary } = req.body as {
        question: string;
        history?: { role: 'user' | 'assistant'; content: string }[];
        crmSummary: unknown;
      };

      const prompt = `
User Question: "${question}"

Live CRM Context Snapshot (all demonstration records are marked as demonstration data):
${JSON.stringify(crmSummary)}

Instructions:
1. Answer the user's question accurately using ONLY the provided CRM records when citing numbers, companies, deals, dates, or contracts.
2. Explicitly separate your answer into two clear markdown sections when applicable:
   - **Recorded CRM Facts** (citing exact companies, stages, values in INR, dates, or stating explicitly if data is unavailable in the CRM)
   - **AI Recommendations & Next Actions** (strategic advice, positioning, emails, or playbooks clearly labelled as AI recommendations)
3. Never invent deals, contacts, or revenue numbers that do not appear in the CRM snapshot.
`;

      const priorTurns = (history || []).slice(-6).map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.content }],
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [...priorTurns, { role: 'user', parts: [{ text: prompt }] }],
        config: {
          systemInstruction: ORANE_CONTEXT_PROMPT,
        },
      });

      res.json({ answer: response.text || 'No response generated.', isAiGenerated: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI Sales Copilot request failed.';
      res.status(502).json({ code: 'AI_UPSTREAM_ERROR', error: message });
    }
  });

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Orane AI server listening on http://localhost:${PORT}`);
  });
}

startServer();
