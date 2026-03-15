/**
 * Gemini AI Question Generator
 * Uses Google's free Gemini API for intelligent MCQ generation
 * 
 * API key can be set via:
 *   1. Settings page in Admin Dashboard (stored in DB)
 *   2. GEMINI_API_KEY environment variable (fallback)
 * 
 * Get your free API key from: https://aistudio.google.com/apikey
 */

const GEMINI_API_URL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const logger = require('../utils/logger');

/**
 * Get the Gemini API key — first from DB settings, then env var.
 */
async function getApiKey() {
  try {
    const Settings = require('../models/Settings');
    const settings = await Settings.getSettings();
    if (settings?.ai?.geminiApiKey) {
      return { key: settings.ai.geminiApiKey, model: settings.ai.geminiModel || 'gemini-2.0-flash', temperature: settings.ai.temperature ?? 0.7 };
    }
  } catch (_) {
    // DB not connected yet or model not registered — fall through
  }
  const envKey = process.env.GEMINI_API_KEY;
  return { key: envKey || null, model: 'gemini-2.0-flash', temperature: 0.7 };
}

async function generateQuestions({ topic, content, count = 5, difficulty = 'medium' }) {
  const { key: apiKey, model, temperature } = await getApiKey();

  if (!apiKey) {
    logger.warn('GEMINI_API_KEY not set - using fallback generator');
    return fallbackGenerator({ topic, content, count, difficulty });
  }

  const prompt = buildPrompt({ topic, content, count, difficulty });
  const apiUrl = `${GEMINI_API_URL_BASE}/${model}:generateContent`;
  
  try {
    const response = await fetch(`${apiUrl}?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: 4096,
        }
      })
    });

    if (!response.ok) {
      const error = await response.text();
      logger.error('Gemini API error:', error);
      return fallbackGenerator({ topic, content, count, difficulty });
    }

    const data = await response.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    
    if (!text) {
      logger.error('No response from Gemini');
      return fallbackGenerator({ topic, content, count, difficulty });
    }

    return parseGeminiResponse(text);
  } catch (error) {
    logger.error('Gemini generation error:', error);
    return fallbackGenerator({ topic, content, count, difficulty });
  }
}

function buildPrompt({ topic, content, count, difficulty }) {
  const difficultyGuide = {
    easy: 'simple, straightforward questions testing basic recall and definitions',
    medium: 'moderate difficulty questions requiring understanding and application of concepts',
    hard: 'challenging questions requiring analysis, comparison, and critical thinking'
  };

  const isSyllabus = content && (
    content.toLowerCase().includes('unit') ||
    content.toLowerCase().includes('chapter') ||
    content.toLowerCase().includes('module') ||
    content.includes('-') ||
    content.includes('•')
  );

  return `You are an expert teacher creating exam questions. Generate ${count} high-quality multiple choice questions (MCQs).

${topic ? `Subject/Topic: ${topic}` : ''}
${content ? `
${isSyllabus ? 'SYLLABUS/COURSE CONTENT:' : 'REFERENCE CONTENT:'}
${content}
` : ''}

Difficulty level: ${difficulty.toUpperCase()} - ${difficultyGuide[difficulty]}

REQUIREMENTS:
1. Questions must be directly based on the provided content/syllabus
2. Cover different topics from the syllabus evenly
3. Each question tests a specific concept or fact
4. Wrong options (distractors) should be plausible but clearly incorrect
5. Avoid "All of the above" or "None of the above" options
6. Questions should be clear, unambiguous, and grammatically correct

IMPORTANT: Return ONLY valid JSON in this exact format, no markdown, no explanation:
{
  "questions": [
    {
      "questionText": "Clear question text here?",
      "options": [
        {"id": "opt_0", "text": "First option"},
        {"id": "opt_1", "text": "Second option"},
        {"id": "opt_2", "text": "Third option"},
        {"id": "opt_3", "text": "Fourth option"}
      ],
      "correctAnswers": ["opt_0"],
      "explanation": "Brief explanation of why this answer is correct"
    }
  ]
}

Rules:
1. Each question must have exactly 4 options
2. Only ONE option should be correct (put its id in correctAnswers array)
3. Make wrong options plausible but clearly incorrect
4. Questions should be clear and unambiguous
5. Include a brief explanation for each answer
6. Vary question types: definitions, concepts, applications, comparisons`;
}

function parseGeminiResponse(text) {
  try {
    // Extract JSON from response (might be wrapped in markdown code blocks)
    let jsonStr = text;
    
    // Remove markdown code blocks if present
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      jsonStr = jsonMatch[1];
    }
    
    // Try to find JSON object in the text
    const objectMatch = jsonStr.match(/\{[\s\S]*\}/);
    if (objectMatch) {
      jsonStr = objectMatch[0];
    }
    
    const parsed = JSON.parse(jsonStr);
    
    if (!parsed.questions || !Array.isArray(parsed.questions)) {
      throw new Error('Invalid response structure');
    }

    // Validate and normalize questions
    return parsed.questions.map((q, idx) => ({
      _id: `ai_${Date.now()}_${idx}`,
      questionText: q.questionText || q.question || 'Question',
      type: 'single',
      options: (q.options || []).map((opt, optIdx) => ({
        id: opt.id || `opt_${optIdx}`,
        text: opt.text || opt
      })),
      correctAnswers: Array.isArray(q.correctAnswers) ? q.correctAnswers : [q.correctAnswers || 'opt_0'],
      explanation: q.explanation || '',
      points: 1
    })).filter(q => q.options.length >= 2);
    
  } catch (error) {
    logger.error('Failed to parse Gemini response:', error);
    logger.error('Raw response:', text.substring(0, 500));
    return [];
  }
}

// Improved fallback when API is not available or rate limited
function fallbackGenerator({ topic, content, count }) {
  const text = content || '';
  const topicName = topic || 'this subject';
  const questions = [];
  
  // Extract meaningful sentences from content
  const sentences = text
    .split(/[.!?]+/)
    .map(s => s.trim())
    .filter(s => s.length > 30 && s.length < 200);
  
  // Extract key terms (capitalized words and longer words)
  const keyTerms = text.match(/\b[A-Z][a-z]{3,}\b/g) || [];
  const uniqueTerms = [...new Set(keyTerms)].slice(0, 10);
  
  // Generate content-based questions if we have sentences
  for (let i = 0; i < Math.min(count, sentences.length); i++) {
    const sentence = sentences[i];
    const words = sentence.split(/\s+/).filter(w => w.length > 4);
    const keyWord = words[Math.floor(words.length / 2)] || words[0] || topicName;
    
    // Create a fill-in-the-blank style question
    const blankSentence = sentence.replace(new RegExp(`\\b${keyWord}\\b`, 'i'), '_____');
    
    if (blankSentence !== sentence) {
      questions.push({
        _id: `fb_${Date.now()}_${questions.length}`,
        questionText: `Complete the statement: "${blankSentence}"`,
        type: 'single',
        options: [
          { id: 'opt_0', text: keyWord },
          { id: 'opt_1', text: uniqueTerms[i % uniqueTerms.length] || 'alternative' },
          { id: 'opt_2', text: 'None of these' },
          { id: 'opt_3', text: 'Cannot be determined' }
        ],
        correctAnswers: ['opt_0'],
        points: 1
      });
    } else {
      // True/false style question from sentence
      questions.push({
        _id: `fb_${Date.now()}_${questions.length}`,
        questionText: `Which statement is correct about ${topicName}?`,
        type: 'single',
        options: [
          { id: 'opt_0', text: sentence },
          { id: 'opt_1', text: `The opposite of: ${sentence.substring(0, 50)}...` },
          { id: 'opt_2', text: `${topicName} is unrelated to this concept` },
          { id: 'opt_3', text: 'None of these statements is correct' }
        ],
        correctAnswers: ['opt_0'],
        points: 1
      });
    }
  }
  
  // Topic-based question templates for variety
  const topicTemplates = [
    {
      q: `What is the primary purpose of ${topicName}?`,
      opts: ['To achieve specific objectives and goals', 'To create confusion', 'It has no purpose', 'To remain unchanged']
    },
    {
      q: `Which best describes ${topicName}?`,
      opts: ['A systematic approach to understanding concepts', 'A random collection of unrelated ideas', 'Something with no practical application', 'An outdated methodology']
    },
    {
      q: `What is essential when studying ${topicName}?`,
      opts: ['Understanding core principles', 'Memorizing without understanding', 'Skipping fundamentals', 'Avoiding practice']
    },
    {
      q: `How does ${topicName} contribute to the field?`,
      opts: ['By providing foundational knowledge', 'By creating obstacles', 'It has no contribution', 'By limiting understanding']
    },
    {
      q: `What characterizes ${topicName}?`,
      opts: ['Structured methodology and clear concepts', 'Complete randomness', 'Lack of any structure', 'Contradictory principles']
    }
  ];
  
  // Fill remaining with topic templates
  let templateIdx = 0;
  while (questions.length < count && templateIdx < topicTemplates.length) {
    const t = topicTemplates[templateIdx];
    questions.push({
      _id: `fb_${Date.now()}_${questions.length}`,
      questionText: t.q,
      type: 'single',
      options: t.opts.map((text, i) => ({ id: `opt_${i}`, text })),
      correctAnswers: ['opt_0'],
      points: 1
    });
    templateIdx++;
  }
  
  return questions.slice(0, count);
}

module.exports = { generateQuestions };
