const { processProductImage } = require('../services/visionService');
const { validatePipelineOutput } = require('../lib/validator');

// Import 9-Agent Protocol (V9.0 — Vision-First Architecture)
const { analyzePersona } = require('../agents/personaAgent');
const { analyzeProduct } = require('../agents/productAgent');
const { analyzeIngredients } = require('../agents/ingredientAgent');
const { analyzeClaims } = require('../agents/claimAgent');
const { analyzePersonalization } = require('../agents/personalizationAgent');
const { fetchEvidence } = require('../agents/evidenceAgent');
const { findAlternatives } = require('../agents/alternativesAgent');
const { generateVerdict } = require('../agents/verdictAgent');
const { assembleReport } = require('../agents/assemblyAgent');
const { researchProductIngredients } = require('../agents/ingredientGuessAgent');
const { enhanceIngredientGuidelines } = require('../services/guidelineWebSearch');

function buildFallbackIngredientRows(ingredientText = '') {
  const tokens = String(ingredientText || '')
    .split(/,|;/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);

  return tokens.map((name) => ({
    name,
    standardGuideline: 'WHO/FSSAI: Verify additive and quantity against product label and daily intake limits.',
    status: 'Caution'
  }));
}

function sanitizeGuidelineText(value) {
  const text = String(value || '').trim();
  if (!text) {
    return '[General Caution]: No verified numeric guideline available; use moderation and monitor intake.';
  }

  const lowered = text.toLowerCase();
  if (['none', 'n/a', 'na', 'null', '-', 'not available'].includes(lowered)) {
    return '[General Caution]: No verified numeric guideline available; use moderation and monitor intake.';
  }

  return text;
}

function sanitizeIngredientRows(rows = []) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    name: row?.name || 'Unknown Ingredient',
    standardGuideline: sanitizeGuidelineText(row?.standardGuideline),
    status: row?.status || 'Caution'
  }));
}

/**
 * MEDO VEDA — CLINICAL PROTOCOL ORCHESTRATOR (V9.0 — Vision-First)
 * 
 * KEY PRINCIPLE: The vision service is the ONLY chance to read the image.
 * All downstream agents work from the data the vision model extracted.
 * 
 * ARCHITECTURE:
 *   Wave 1: Vision + Persona (parallel)        — ~5-15s
 *   Wave 2: Ingredients + Claims + Research     — ~5-8s
 *   Wave 3: Personalization + Evidence + Alts   — ~3-5s
 *   Wave 4: Verdict + Assembly                  — ~2-3s
 *   Total expected: 15-30s
 *   Safety timeout: 60s
 */
async function runAnalysisPipeline(inputData, userProfile, scanId = null) {
  const { setStatus } = require('../lib/scanStatusStore');
  const updateStatus = (step, label) => {
    console.log(`[Pipeline Step ${step}] ${label}`);
    if (scanId) setStatus(scanId, { step, label });
  };

  const pipelineStart = Date.now();
  const elapsed = () => `${((Date.now() - pipelineStart) / 1000).toFixed(1)}s`;
  console.log('[PIPELINE START]', new Date().toISOString(), '| scanId:', scanId);
  const isImage = inputData.type === 'image';

  // SAFETY BACKSTOP — 60s
  const pipelineTimeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Pipeline safety timeout: 60s exceeded')), 60000)
  );

  try {
    const pipelineWork = async () => {
      // ══════════════════════════════════════════════════════════════
      // WAVE 1: DISCOVERY (Vision + Persona)
      // ══════════════════════════════════════════════════════════════
      updateStatus(1, 'Reading product label...');
      const w1Start = Date.now();

      // Ensure userProfile promise is resolved before passing to PersonaAgent
      const resolvedUserProfile = (userProfile && typeof userProfile.then === 'function')
        ? await userProfile.catch(() => ({}))
        : (userProfile || {});

      const parseTextInput = (rawText = '') => {
        const text = String(rawText || '');
        const nameMatch = text.match(/PRODUCT_NAME:\s*(.+)/i) || text.match(/PRODUCT:\s*([^|\n]+)/i);
        const ingMatch = text.match(/INGREDIENTS_LIST:\s*([\s\S]*?)(?:\nRAW_EXTRACTION_CONTEXT:|$)/i)
          || text.match(/INGREDIENTS:\s*([\s\S]+)/i);
        return {
          productName: nameMatch ? nameMatch[1].trim() : text.split('\n')[0].trim().slice(0, 120) || 'Unknown Product',
          ingredients: ingMatch ? ingMatch[1].trim() : '',
        };
      };

      const parsedFallback = !isImage ? parseTextInput(inputData.content) : null;

      const [rawPersona, discoveryResult] = await Promise.all([
        safeAgentCall(() => analyzePersona(resolvedUserProfile, { modelType: 'agility' }), 'PersonaAgent', { personaType: 'General' }, 15000),
        isImage
          ? safeAgentCall(() => processProductImage(inputData.content), 'VisionService', { living_being: false, category: 'Food', structured: {} }, 30000)
          : safeAgentCall(() => analyzeProduct(inputData.content, { modelType: 'agility' }), 'ProductAgent', parsedFallback || { productName: inputData.content }, 15000)
      ]);
      const persona = (rawPersona && !rawPersona.error) ? rawPersona : { personaType: 'General Adult', highRiskIngredients: [], relevantClaimCategories: [], personalizationLens: 'General wellness and nutritional balance.', isDefault: true };

      console.log(`[WAVE 1] ${((Date.now() - w1Start) / 1000).toFixed(1)}s`);

      // NON-FOOD or UNREADABLE speciment EXIT
      if (discoveryResult.living_being === true ||
        discoveryResult.category === 'Non-Food' ||
        discoveryResult.structured?.product_name === "UNREADABLE_SPECIMEN") {
        return assembleReport({
          product: {
            productName: discoveryResult.structured?.product_name === "UNREADABLE_SPECIMEN"
              ? "Unreadable Product Label"
              : (discoveryResult.structured?.product_name || "Non-Food Item"),
            imageUrl: inputData.imageUrl
          },
          status: 'N/A'
        });
      }

      const isMostlyNull = (nut) => {
        if (!nut) return true;
        const values = [nut.calories, nut.fat, nut.sugar, nut.salt, nut.protein, nut.carbohydrates];
        return values.every(v => v === 0 || v === null || v === undefined);
      };

      // Build product data from vision extraction or text extraction (ignoring LLM error objects)
      const safeDiscovery = (discoveryResult && !discoveryResult.error) ? discoveryResult : {};
      let product = isImage ? {
        productName: safeDiscovery.structured?.product_name || safeDiscovery.structured?.productName || "Unknown Product",
        brand: safeDiscovery.structured?.brand || null,
        ingredients: safeDiscovery.structured?.ingredients || "",
        nutrition: safeDiscovery.structured?.nutrition || null,
        marketingClaims: safeDiscovery.structured?.marketing_claims || [],
        imageUrl: inputData.imageUrl || safeDiscovery.image_url || null,
        needsResearch: Boolean(safeDiscovery.needs_research) ||
          (!safeDiscovery.structured?.ingredients) ||
          isMostlyNull(safeDiscovery.structured?.nutrition)
      } : {
        ...safeDiscovery,
        productName: safeDiscovery.productName || parsedFallback?.productName || "Unknown Product",
        ingredients: safeDiscovery.ingredients || parsedFallback?.ingredients || "",
        marketingClaims: Array.isArray(safeDiscovery.marketingClaims) ? safeDiscovery.marketingClaims : [],
        nutrition: safeDiscovery.nutrition || null,
        needsResearch: (!(safeDiscovery.ingredients || parsedFallback?.ingredients)) || isMostlyNull(safeDiscovery.nutrition)
      };

      console.log(`[Pipeline] Product: "${product.productName}", Ingredients: ${product.ingredients?.length || 0} chars, Claims: ${product.marketingClaims?.length || 0}`);

      // ══════════════════════════════════════════════════════════════
      // WAVE 2: ANALYSIS & RESEARCH (Parallel)
      // ══════════════════════════════════════════════════════════════
      updateStatus(4, 'Analyzing ingredients and claims...');
      const w2Start = Date.now();

      const normalizedProductName = String(product.productName || '').trim().toLowerCase();
      const researchQueryName = (!normalizedProductName || normalizedProductName === 'unknown product')
        ? (product.brand || product.productName)
        : product.productName;

      // Kick off Research early if vision extraction was poor
      const researchPromise = product.needsResearch
        ? safeAgentCall(() => researchProductIngredients(researchQueryName, safeDiscovery.category || 'Food'), 'ResearchAgent', null, 15000)
        : Promise.resolve(null);

      const [ingredientsData, claimsData, researchData] = await Promise.all([
        safeAgentCall(() => analyzeIngredients(product.ingredients, product, persona, { modelType: 'agility' }), 'IngredientAgent', [], 15000),
        safeAgentCall(() => analyzeClaims(product.productName, product.ingredients, product.marketingClaims, { modelType: 'agility' }), 'ClaimAgent', [], 12000),
        researchPromise
      ]);

      console.log(`[WAVE 2] ${((Date.now() - w2Start) / 1000).toFixed(1)}s | Ingredients: ${ingredientsData?.length || 0}, Claims: ${claimsData?.length || 0}`);

      // Merge Research if vision extraction was incomplete
      let finalIngredients = Array.isArray(ingredientsData) ? ingredientsData : [];
      if (finalIngredients.length === 0 && product.ingredients) {
        finalIngredients = buildFallbackIngredientRows(product.ingredients);
      }
      if (researchData && !researchData.error) {
        if (researchData.guessed_ingredients && (!product.ingredients || product.ingredients.length < 10)) {
          product.ingredients = researchData.guessed_ingredients;
        }
        if (researchData.nutrition) {
          const baseNutrition = product.nutrition || {};
          const mergedNutrition = { ...baseNutrition };

          for (const key of ['calories', 'fat', 'sugar', 'salt', 'protein', 'carbohydrates']) {
            const current = baseNutrition[key];
            const fallback = researchData.nutrition[key];
            const isCurrentMissing = current === null || current === undefined || current === '';

            if (isCurrentMissing && fallback !== null && fallback !== undefined && fallback !== '') {
              mergedNutrition[key] = fallback;
            }
          }

          product.nutrition = mergedNutrition;
        }
        // Re-analyze if initial extraction was empty
        if (finalIngredients.length < 2 && researchData.guessed_ingredients) {
          finalIngredients = await safeAgentCall(() => analyzeIngredients(product.ingredients, product, persona, { modelType: 'agility' }), 'IngredientAgent_Retry', [], 10000);
        }

        if (finalIngredients.length < 2 && researchData.guessed_ingredients) {
          finalIngredients = buildFallbackIngredientRows(researchData.guessed_ingredients);
        }
      }

      finalIngredients = sanitizeIngredientRows(finalIngredients);
      const enrichedIngredients = await safeAgentCall(
        () => enhanceIngredientGuidelines(finalIngredients),
        'GuidelineWebSearch',
        finalIngredients,
        12000
      );
      if (Array.isArray(enrichedIngredients) && enrichedIngredients.length > 0) {
        finalIngredients = enrichedIngredients;
      }

      // ══════════════════════════════════════════════════════════════
      // WAVE 3: SYNTHESIS & VERDICT (Max Parallel)
      // ══════════════════════════════════════════════════════════════
      updateStatus(7, 'Synthesizing verdict...');
      const w3Start = Date.now();

      const resolvedPersona = (persona instanceof Promise) ? await persona : (persona || {});

      const [personaData, evidence, alts, verdict] = await Promise.all([
        safeAgentCall(() => analyzePersonalization(finalIngredients, resolvedPersona, { modelType: 'agility' }), 'Personalization', {}, 10000),
        safeAgentCall(() => fetchEvidence(finalIngredients, false, false, { modelType: 'agility' }), 'Evidence', {}, 10000),
        safeAgentCall(() => findAlternatives(product, finalIngredients, resolvedPersona, { modelType: 'agility' }), 'Alts', [], 10000),
        safeAgentCall(() => generateVerdict({ product, ingredients: finalIngredients, persona: resolvedPersona }, { modelType: 'agility' }), 'Verdict', { overallVerdict: "caution" }, 10000)
      ]);

      console.log(`[WAVE 3] ${((Date.now() - w3Start) / 1000).toFixed(1)}s`);

      // ══════════════════════════════════════════════════════════════
      // WAVE 4: ASSEMBLY
      // ══════════════════════════════════════════════════════════════
      const finalReport = assembleReport({
        product, ingredients: finalIngredients, marketingClaims: claimsData,
        persona: personaData, evidence, alternatives: alts, verdict
      });

      console.log(`[PIPELINE_TOTAL] ${elapsed()}`);
      return validatePipelineOutput(finalReport);
    };

    return await Promise.race([pipelineWork(), pipelineTimeout]);

  } catch (err) {
    console.error(`[Pipeline] Fatal:`, err.message);
    updateStatus(0, 'Returning fail-safe report.');
    return assembleReport({ product: { productName: "Analysis Interrupted", brand: "System Busy" }, status: 'N/A' });
  }
}

async function safeAgentCall(agentFn, agentName, fallbackData, timeoutMs = 30000) {
  const start = Date.now();
  try {
    const result = await Promise.race([
      agentFn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`${agentName} timeout after ${timeoutMs}ms`)), timeoutMs))
    ]);
    console.log(`[${agentName}] OK in ${Date.now() - start}ms`);
    return result;
  } catch (err) {
    console.error(`[${agentName}] FAILED in ${Date.now() - start}ms:`, err.message);
    return fallbackData;
  }
}

module.exports = { runAnalysisPipeline };
