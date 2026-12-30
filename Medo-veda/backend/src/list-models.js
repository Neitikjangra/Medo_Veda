require('dotenv').config();

async function listAllModels() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error('GEMINI_API_KEY or GOOGLE_API_KEY is missing');
    return;
  }
  console.log(`Listing models...`);

  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
    const data = await response.json();
    console.log("Available Models:", JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("List Models Failed:", err.message);
  }
}

listAllModels();
