const { GoogleGenAI } = require("@google/genai");
require('dotenv').config();

async function test(modelName) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error('GEMINI_API_KEY or GOOGLE_API_KEY is missing');
    return;
  }
  const ai = new GoogleGenAI({ apiKey });
  console.log(`Testing model: ${modelName}`);

  try {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: "Hello.",
    });
    console.log(`Success [${modelName}]:`, response.text);
  } catch (err) {
    console.error(`Failed [${modelName}]:`, err.status, err.message);
  }
}

async function runAll() {
  await test("gemini-2.5-flash");
}

runAll();
