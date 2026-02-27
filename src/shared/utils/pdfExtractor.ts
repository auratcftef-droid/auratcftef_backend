/**
 * PDF Text Extraction Utility
 * Uses pdfjs-dist for text-based PDFs and Tesseract.js OCR for scanned PDFs
 * NO AI INVOLVED - Pure library-based extraction
 */

import fs from 'fs';

let canvasModule: any = null;
let TesseractModule: any = null;

// Dynamic imports for optional dependencies
let pdfjsLib: any;
let ocrAvailable = false;

async function loadPdfJs() {
  if (!pdfjsLib) {
    try {
      // pdfjs-dist v4: Import from build/pdf.mjs directly
      // This is the Node.js compatible build
      // @ts-ignore - pdfjs-dist/build/pdf.mjs is a valid ESM module
      const pdfjsModule = await import('pdfjs-dist/build/pdf.mjs');
      
      // pdfjs-dist exports the API directly
      pdfjsLib = pdfjsModule;
      
      // Configure worker - for Node.js, we can use a file path or disable
      try {
        // Try to resolve worker file path
        const workerPath = require.resolve('pdfjs-dist/build/pdf.worker.mjs');
        // For Node.js, use file:// protocol or absolute path
        pdfjsLib.GlobalWorkerOptions.workerSrc = `file://${workerPath}`;
      } catch (workerError) {
        // Worker not critical for basic text extraction in Node.js
        // Disable worker (will use main thread)
        pdfjsLib.GlobalWorkerOptions.workerSrc = '';
        console.warn('⚠️ PDF.js worker not configured, using main thread');
      }
      
      console.log('✅ pdfjs-dist loaded successfully');
    } catch (error: any) {
      console.error('❌ Failed to load pdfjs-dist:', error);
      console.error('   Error details:', {
        message: error.message,
        stack: error.stack?.substring(0, 300)
      });
      throw new Error(`PDF extraction library (pdfjs-dist) not available: ${error.message}`);
    }
  }
  return pdfjsLib;
}

async function loadOcrDependencies(): Promise<boolean> {
  if (ocrAvailable) return true;
  
  try {
    // Try to load canvas module
    if (!canvasModule) {
      try {
        canvasModule = await import('canvas');
        console.log('✅ Canvas module loaded');
      } catch (canvasError: any) {
        console.warn('⚠️ Canvas module not available:', canvasError.message);
        console.warn('   Install with: npm install canvas');
        console.warn('   On Linux, also install: sudo apt-get install libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev build-essential g++');
        return false;
      }
    }
    
    // Try to load tesseract.js module
    if (!TesseractModule) {
      try {
        const tesseractImport = await import('tesseract.js');
        // tesseract.js exports createWorker, not a default export
        TesseractModule = tesseractImport.createWorker || tesseractImport;
        console.log('✅ Tesseract.js module loaded');
      } catch (tesseractError: any) {
        console.warn('⚠️ Tesseract.js module not available:', tesseractError.message);
        console.warn('   Install with: npm install tesseract.js');
        return false;
      }
    }
    
    ocrAvailable = true;
    console.log('✅ OCR dependencies loaded successfully (canvas + tesseract.js)');
    return true;
  } catch (error: any) {
    ocrAvailable = false;
    console.warn('⚠️ OCR fallback disabled. Install optional deps with: npm install canvas tesseract.js');
    console.warn('   OCR load error:', error.message);
    return false;
  }
}

interface ExtractionResult {
  text: string;
  pageCount: number;
  extractionMethod: 'pdfjs' | 'ocr' | 'hybrid';
  metadata?: {
    title?: string;
    author?: string;
    subject?: string;
  };
}

/**
 * Extract text from PDF using pdfjs-dist (handles text-based PDFs)
 */
async function extractTextWithPdfJs(pdfBuffer: Buffer): Promise<{ text: string; pageCount: number; metadata: any }> {
  const pdfjs = await loadPdfJs();
  
  // pdfjs-dist API: getDocument is the main entry point
  // Check if getDocument exists, if not try alternative API
  if (!pdfjs.getDocument) {
    throw new Error('pdfjs-dist getDocument method not found. API may have changed.');
  }
  
  const loadingTask = pdfjs.getDocument({ 
    data: pdfBuffer,
    useSystemFonts: true // Better font handling in Node.js
  });
  
  const pdf = await loadingTask.promise;
  const numPages = pdf.numPages;

  let fullText = '';
  let metadata: any = {};
  
  try {
    const metadataResult = await pdf.getMetadata();
    metadata = metadataResult?.info || {};
  } catch (metaError) {
    console.warn('⚠️ Could not extract PDF metadata:', metaError);
  }

  // Extract text from each page
  console.log(`📄 Starting extraction from ${numPages} pages...`);
  
  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    try {
      console.log(`📖 Extracting page ${pageNum}/${numPages}...`);
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      
      // Log page extraction details
      const itemCount = textContent.items?.length || 0;
      console.log(`   Found ${itemCount} text items on page ${pageNum}`);
      
      // Reconstruct text from text items
      // Method 1: Try sorted extraction (preserves reading order)
      let pageText = '';
      
      if (textContent.items && textContent.items.length > 0) {
        // Sort by y-position (top to bottom) then x-position (left to right) to preserve reading order
        const items = textContent.items.map((item: any, index: number) => ({
          str: item.str || '',
          x: item.transform?.[4] || 0, // x position
          y: item.transform?.[5] || 0, // y position
          index
        }));
        
        // Sort by y (top to bottom), then by x (left to right)
        items.sort((a, b) => {
          const yDiff = b.y - a.y; // Higher y = top of page
          if (Math.abs(yDiff) > 5) return yDiff; // Different line
          return a.x - b.x; // Same line, sort left to right
        });
        
        // Join text items - add space between items, newline when y position changes significantly
        let lastY = null;
        
        for (const item of items) {
          if (item.str && item.str.trim()) {
            // Add newline if we moved to a new line (y changed significantly)
            if (lastY !== null && Math.abs(item.y - lastY) > 5) {
              pageText += '\n';
            } else if (pageText && !pageText.endsWith(' ') && !pageText.endsWith('\n')) {
              // Add space between words on same line
              pageText += ' ';
            }
            pageText += item.str;
            lastY = item.y;
          }
        }
      }
      
      // Method 2: If sorted extraction is empty or too short, try simple concatenation
      // Some PDFs have text items that don't have proper transform matrices
      if (!pageText || pageText.trim().length < 10) {
        console.warn(`   ⚠️ Page ${pageNum}: Sorted extraction returned ${pageText.length} chars, trying simple concatenation...`);
        const simpleText = (textContent.items || [])
          .map((item: any) => item.str || '')
          .filter((str: string) => str.trim())
          .join(' ');
        
        if (simpleText.length > pageText.length) {
          console.log(`   ✅ Simple concatenation found ${simpleText.length} chars (vs ${pageText.length} from sorted)`);
          pageText = simpleText;
        }
      }
      
      // Method 3: Try getTextContent with different options if still empty
      if (!pageText || pageText.trim().length < 10) {
        console.warn(`   ⚠️ Page ${pageNum}: Both methods returned minimal text, trying alternative extraction...`);
        try {
          // Try getting text with normalizeWhitespace option
          const altTextContent = await page.getTextContent({ normalizeWhitespace: false });
          if (altTextContent.items && altTextContent.items.length > 0) {
            const altText = altTextContent.items
              .map((item: any) => item.str || '')
              .filter((str: string) => str.trim())
              .join(' ');
            if (altText.length > pageText.length) {
              console.log(`   ✅ Alternative extraction found ${altText.length} chars`);
              pageText = altText;
            }
          }
        } catch (altError) {
          console.warn(`   ⚠️ Alternative extraction failed for page ${pageNum}:`, altError);
        }
      }
      
      const pageTextLength = pageText.length;
      console.log(`   Extracted ${pageTextLength} characters from page ${pageNum}`);
      
      if (pageTextLength > 0) {
        // Log first 200 chars to verify content
        const preview = pageText.substring(0, 200).replace(/\n/g, ' ');
        console.log(`   Preview: "${preview}..."`);
        
        // Check for PARTIE indicators
        const lowerText = pageText.toLowerCase();
        if (lowerText.includes('partie 1') || lowerText.includes('partie1') || lowerText.includes('compréhension écrite')) {
          console.log(`   ✅ Found PARTIE 1 content on page ${pageNum}`);
        }
        if (lowerText.includes('partie 2') || lowerText.includes('partie2') || lowerText.includes('expression écrite')) {
          console.log(`   ✅ Found PARTIE 2 content on page ${pageNum}`);
        }
      } else {
        console.warn(`   ⚠️ Page ${pageNum} extracted 0 characters - page might be empty or image-based`);
      }
      
      fullText += pageText;
      
      // Add page separator only if we have content
      if (pageText.trim().length > 0) {
        fullText += '\n\n';
      }
    } catch (pageError: any) {
      console.error(`❌ Error extracting page ${pageNum}:`, pageError.message);
      console.error(`   Stack:`, pageError.stack?.substring(0, 300));
      fullText += `\n\n[Page ${pageNum} extraction failed: ${pageError.message}]\n\n`;
    }
  }
  
  console.log(`✅ Total extracted text length: ${fullText.length} characters`);
  
  // Final diagnostic: Check what was extracted
  const normalizedFullText = fullText.toLowerCase();
  const hasPartie1 = normalizedFullText.includes('partie 1') || 
                     normalizedFullText.includes('partie1') || 
                     normalizedFullText.includes('compréhension écrite') ||
                     normalizedFullText.includes('comprehension ecrite');
  const hasPartie2 = normalizedFullText.includes('partie 2') || 
                     normalizedFullText.includes('partie2') || 
                     normalizedFullText.includes('expression écrite') ||
                     normalizedFullText.includes('expression ecrite');
  
  console.log(`📋 Extraction Summary:`);
  console.log(`   - Total pages: ${numPages}`);
  console.log(`   - Total characters: ${fullText.length}`);
  console.log(`   - Contains PARTIE 1: ${hasPartie1 ? '✅ YES' : '❌ NO'}`);
  console.log(`   - Contains PARTIE 2: ${hasPartie2 ? '✅ YES' : '❌ NO'}`);
  
  if (!hasPartie1 && hasPartie2) {
    console.error(`❌ CRITICAL: PARTIE 1 is MISSING from extraction!`);
    console.error(`   - Only PARTIE 2 was found`);
    console.error(`   - This means pages containing PARTIE 1 were not extracted properly`);
    console.error(`   - Possible causes:`);
    console.error(`     1. PARTIE 1 pages are image-based (scanned) - need OCR`);
    console.error(`     2. PARTIE 1 pages have no extractable text items`);
    console.error(`     3. PDF structure issue preventing page extraction`);
    console.error(`   - First 500 chars: "${fullText.substring(0, 500)}"`);
  }

  return {
    text: fullText.trim(),
    pageCount: numPages,
    metadata: metadata
  };
}

/**
 * Extract text from PDF page using OCR (Tesseract.js)
 * NOTE: Currently disabled - requires canvas and tesseract.js
 * To enable: uncomment code in loadOcrDependencies() and install dependencies
 */
async function extractTextWithOCR(pdfBuffer: Buffer, pageNum: number): Promise<string> {
  if (!canvasModule || !TesseractModule) {
    throw new Error('OCR dependencies not loaded');
  }

  const pdfjs = await loadPdfJs();
  const doc = await pdfjs.getDocument({ data: pdfBuffer }).promise;
  const page = await doc.getPage(pageNum);
  // Higher scale = better OCR quality (was 2, now 3 for better recognition)
  const viewport = page.getViewport({ scale: 3.0 });

  class NodeCanvasFactory {
    create(width: number, height: number) {
      const canvas = canvasModule!.createCanvas(width, height);
      const context = canvas.getContext('2d');
      return { canvas, context };
    }
    reset(canvasAndContext: any, width: number, height: number) {
      canvasAndContext.canvas.width = width;
      canvasAndContext.canvas.height = height;
    }
    destroy(canvasAndContext: any) {
      canvasAndContext.canvas = null;
      canvasAndContext.context = null;
    }
  }

  const canvasFactory = new NodeCanvasFactory();
  const { canvas, context } = canvasFactory.create(viewport.width, viewport.height);
  const renderContext = {
    canvasContext: context,
    viewport,
    canvasFactory
  };
  await page.render(renderContext).promise;
  const imageBuffer = canvas.toBuffer('image/png');
  
  // tesseract.js v6 uses createWorker API
  const tesseract = TesseractModule as any;
  if (tesseract.createWorker) {
    const worker = await tesseract.createWorker('fra+eng');
    try {
      const { data: { text } } = await worker.recognize(imageBuffer);
      return text || '';
    } finally {
      await worker.terminate();
    }
  } else if (tesseract.recognize) {
    // Fallback for older API
    const result = await tesseract.recognize(imageBuffer, 'fra+eng', {
      logger: () => {}
    });
    return result.data.text || '';
  } else {
    throw new Error('Tesseract.js API not recognized');
  }
}

/**
 * Main extraction function: tries pdfjs first, falls back to pdf-parse, then OCR if needed
 */
export async function extractTextFromPDF(filePath: string): Promise<ExtractionResult> {
  const pdfBuffer = fs.readFileSync(filePath);
  const MIN_TEXT_THRESHOLD = 1000; // If extracted text is below this, try OCR

  try {
    // Step 1: Try pdfjs-dist extraction (fast, works for text-based PDFs)
    console.log('📖 Attempting text extraction with pdfjs-dist...');
    let pdfjsResult;
    
    try {
      pdfjsResult = await extractTextWithPdfJs(pdfBuffer);
    } catch (pdfjsError: any) {
      console.warn('⚠️ pdfjs-dist extraction failed:', pdfjsError.message);
      console.log('📖 Falling back to pdf-parse...');
      
      // Fallback to pdf-parse if pdfjs-dist fails
      try {
        const pdfParse = (await import('pdf-parse')).default;
        const pdfData = await pdfParse(pdfBuffer);
        
        pdfjsResult = {
          text: pdfData.text || '',
          pageCount: pdfData.numpages || 0,
          metadata: pdfData.info || {}
        };
        
        console.log('✅ Successfully extracted using pdf-parse fallback');
      } catch (parseError: any) {
        console.error('❌ pdf-parse fallback also failed:', parseError.message);
        throw new Error(`Both pdfjs-dist and pdf-parse failed: ${pdfjsError.message}`);
      }
    }
    
    let extractedText = pdfjsResult.text;
    let extractionMethod: 'pdfjs' | 'ocr' | 'hybrid' = 'pdfjs';

    // Step 2: Check if extraction is sufficient
    const textLength = extractedText.replace(/\s+/g, '').length; // Count non-whitespace chars
    
    // Check if we're missing PARTIE 1 but have PARTIE 2 (indicates incomplete extraction)
    const normalizedText = extractedText.toLowerCase();
    const hasPartie1 = normalizedText.includes('partie 1') || 
                       normalizedText.includes('partie1') || 
                       normalizedText.includes('compréhension écrite') ||
                       normalizedText.includes('comprehension ecrite');
    const hasPartie2 = normalizedText.includes('partie 2') || 
                       normalizedText.includes('partie2') || 
                       normalizedText.includes('expression écrite') ||
                       normalizedText.includes('expression ecrite');
    
    const needsOCR = textLength < MIN_TEXT_THRESHOLD || (!hasPartie1 && hasPartie2);
    
    if (needsOCR && pdfjsResult.pageCount > 0) {
      if (!hasPartie1 && hasPartie2) {
        console.log(`⚠️ PARTIE 1 is missing but PARTIE 2 found. Text extraction incomplete (${textLength} chars). Checking for OCR fallback...`);
      } else {
        console.log(`⚠️ Text extraction returned only ${textLength} characters. Checking for OCR fallback...`);
      }
      
      // Step 3: OCR fallback for pages with insufficient text (if available)
      const ocrEnabled = await loadOcrDependencies();
      
      if (ocrEnabled) {
        let ocrText = '';
        const pagesToOCR: number[] = [];
        const pagesWithText: number[] = [];

        // Process ALL pages with OCR, not just first few
        console.log(`🔍 Starting OCR on all ${pdfjsResult.pageCount} pages...`);
        for (let pageNum = 1; pageNum <= pdfjsResult.pageCount; pageNum++) {
          try {
            console.log(`🔍 Running OCR on page ${pageNum}/${pdfjsResult.pageCount}...`);
            const pageOcrText = await extractTextWithOCR(pdfBuffer, pageNum);
            const ocrTextLength = pageOcrText.trim().length;

            console.log(`   OCR extracted ${ocrTextLength} characters from page ${pageNum}`);
            
            // Lower threshold - accept any OCR text, even if short (might be partial page)
            if (ocrTextLength > 10) {
              ocrText += `\n\n--- Page ${pageNum} (OCR) ---\n\n${pageOcrText.trim()}`;
              pagesToOCR.push(pageNum);
              
              // Check if this page has PARTIE 1
              const lowerOcrText = pageOcrText.toLowerCase();
              if (lowerOcrText.includes('partie 1') || lowerOcrText.includes('partie1') || lowerOcrText.includes('compréhension écrite')) {
                console.log(`   ✅ Found PARTIE 1 content via OCR on page ${pageNum}`);
                pagesWithText.push(pageNum);
              }
              if (lowerOcrText.includes('partie 2') || lowerOcrText.includes('partie2') || lowerOcrText.includes('expression écrite')) {
                console.log(`   ✅ Found PARTIE 2 content via OCR on page ${pageNum}`);
                pagesWithText.push(pageNum);
              }
            } else {
              console.warn(`   ⚠️ OCR on page ${pageNum} returned only ${ocrTextLength} characters`);
            }
          } catch (ocrError: any) {
            console.error(`❌ OCR failed for page ${pageNum}:`, ocrError.message);
            console.error(`   Stack:`, ocrError.stack?.substring(0, 200));
          }
        }

        if (ocrText.length > 0) {
          if (extractedText.length > 0) {
            extractedText = `${extractedText}\n\n--- OCR Supplement (Pages ${pagesToOCR.join(', ')}) ---\n\n${ocrText}`;
            extractionMethod = 'hybrid';
          } else {
            extractedText = ocrText;
            extractionMethod = 'ocr';
          }
          console.log(`✅ OCR extracted ${ocrText.length} characters from ${pagesToOCR.length} pages: [${pagesToOCR.join(', ')}]`);
          if (pagesWithText.length > 0) {
            console.log(`   Pages with PARTIE content: [${pagesWithText.join(', ')}]`);
          }
        } else {
          console.warn(`⚠️ OCR processed ${pdfjsResult.pageCount} pages but extracted no text`);
        }
      } else {
        console.warn(`⚠️ OCR not available. PDF may be image-based (scanned).`);
        console.warn(`   Install canvas and tesseract.js for OCR support: npm install canvas tesseract.js`);
        console.warn(`   On Linux, also install: sudo apt-get install libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev build-essential g++`);
      }
    }

    // Normalize extracted text
    extractedText = extractedText
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n{4,}/g, '\n\n\n') // Remove excessive newlines
      .trim();

    console.log(`✅ PDF Extraction Complete:`);
    console.log(`   - Method: ${extractionMethod}`);
    console.log(`   - Pages: ${pdfjsResult.pageCount}`);
    console.log(`   - Extracted characters: ${extractedText.length}`);
    if (pdfjsResult.metadata.title) {
      console.log(`   - Title: ${pdfjsResult.metadata.title}`);
    }

    // Log preview
    if (extractedText.length > 1000) {
      console.log(`📄 First 500 chars: "${extractedText.substring(0, 500)}..."`);
      console.log(`📄 Last 500 chars: "...${extractedText.substring(extractedText.length - 500)}"`);
    } else {
      console.log(`📄 Full content: "${extractedText}"`);
    }

    // Verify extraction completeness
    if (pdfjsResult.pageCount > 1 && extractedText.length < 500) {
      console.warn(`⚠️ WARNING: PDF has ${pdfjsResult.pageCount} pages but only ${extractedText.length} characters extracted.`);
      console.warn(`   This might indicate: scanned PDF (image-based), complex layout, or extraction issue.`);
    }

    // Content verification - check for expected content
    if (extractedText.length > 0) {
      const normalizedText = extractedText.toLowerCase();
      const hasPartie1 = normalizedText.includes('partie 1') || 
                        normalizedText.includes('partie1') || 
                        normalizedText.includes('compréhension écrite') ||
                        normalizedText.includes('comprehension ecrite');
      const hasPartie2 = normalizedText.includes('partie 2') || 
                        normalizedText.includes('partie2') || 
                        normalizedText.includes('expression écrite') ||
                        normalizedText.includes('expression ecrite');
      
      console.log(`📋 Content verification:`);
      console.log(`   - Contains "PARTIE 1" or "Compréhension": ${hasPartie1}`);
      console.log(`   - Contains "PARTIE 2" or "Expression": ${hasPartie2}`);
      console.log(`   - Total characters: ${extractedText.length}`);
      console.log(`   - Total pages processed: ${pdfjsResult.pageCount}`);
      
      // Check if we're missing PARTIE 1 but have PARTIE 2
      if (!hasPartie1 && hasPartie2) {
        console.error(`❌ CRITICAL: PDF extraction appears INCOMPLETE!`);
        console.error(`   - Missing PARTIE 1 content (should be at the beginning)`);
        console.error(`   - Only found PARTIE 2 content`);
        console.error(`   - Extracted ${extractedText.length} characters from ${pdfjsResult.pageCount} pages`);
        console.error(`   - First 500 chars: "${extractedText.substring(0, 500)}"`);
        console.error(`   - This suggests pages 1-X may not have been extracted properly`);
        console.error(`   - Possible causes: PDF structure issue, text in images, or extraction bug`);
        
        // Try to find where PARTIE 2 starts to estimate how much content is missing
        const partie2Index = normalizedText.indexOf('partie 2') || normalizedText.indexOf('partie2') || normalizedText.indexOf('expression écrite');
        if (partie2Index > 0) {
          console.error(`   - PARTIE 2 starts at character ${partie2Index} (${Math.round(partie2Index/extractedText.length*100)}% into document)`);
          console.error(`   - This suggests ${partie2Index} characters of content BEFORE PARTIE 2 may be missing`);
        }
      }
    }

    if (!extractedText || extractedText.trim().length === 0) {
      throw new Error('PDF extraction returned empty text. The PDF might be image-based (scanned) or corrupted.');
    }

    return {
      text: extractedText,
      pageCount: pdfjsResult.pageCount,
      extractionMethod,
      metadata: pdfjsResult.metadata
    };

  } catch (error: any) {
    console.error('❌ PDF extraction error:', error);
    console.error('   Error details:', {
      message: error.message,
      stack: error.stack?.substring(0, 500),
      name: error.name
    });
    throw new Error(`Failed to extract text from PDF: ${error.message}`);
  }
}
