// Playwright bot that joins Google Meet; records tab audio via getDisplayMedia.
import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
dotenv.config();

const meetUrl = process.argv[2] || process.env.MEET_URL;
const maxMinutes = parseInt(process.argv[3] || process.env.MAX_DURATION_MIN || '60', 10);
if (!meetUrl) { console.error('Usage: node joiner/bot.js <meetUrl> [maxMinutes]'); process.exit(1); }

const OUTPUT_DIR = process.env.OUTPUT_DIR || 'joiner/recordings';
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
const ts = new Date().toISOString().replace(/[:.]/g,'-');
const outWebm = path.join(OUTPUT_DIR, `meet_${ts}.webm`);

const email = process.env.GOOGLE_EMAIL;
const password = process.env.GOOGLE_PASSWORD;
const displayName = process.env.BOT_DISPLAY_NAME || 'Note Taker (Recording)';

(async () => {
  const userDataDir = path.join('joiner','profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const browser = await chromium.launchPersistentContext(userDataDir, {
    headless: false, viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox','--allow-http-screen-capture','--enable-usermedia-screen-capturing','--use-fake-ui-for-media-stream','--disable-features=AudioServiceSandbox','--autoplay-policy=no-user-gesture-required','--auto-select-desktop-capture-source=Entire screen','--enable-features=WebRTCPipeWireCapturer']
  });
  const page = await browser.newPage();

  console.log('Checking login status...');
  await page.goto('https://accounts.google.com/');
  await page.waitForTimeout(2000);
  
  // Check if already logged in
  const needsLogin = await page.locator('input[type="email"]').count() > 0;
  
  if (needsLogin) {
    console.log('Logging in...');
    await page.fill('input[type="email"]', email, { timeout: 15000 });
    await page.click('button:has-text("Next")'); await page.waitForTimeout(1500);
    await page.fill('input[type="password"]', password, { timeout: 15000 });
    await page.click('button:has-text("Next")'); await page.waitForLoadState('networkidle');
  } else {
    console.log('Already logged in!');
  }

  console.log('Go to Meet:', meetUrl);
  await page.goto(meetUrl, { waitUntil: 'domcontentloaded' });
  async function clickIfVisible(selector) {
    const el = page.locator(selector);
    if (await el.count() > 0 && await el.first().isVisible()) { try { await el.first().click({ timeout: 2000 }); } catch {} }
  }
  await page.waitForTimeout(4000);
  await clickIfVisible('[aria-label*="Turn off microphone"], [aria-label="Microphone on"]');
  await clickIfVisible('[aria-label*="Turn off camera"], [aria-label="Camera on"]');
  if (await page.locator('input[placeholder*="name" i]').count() > 0) { await page.fill('input[placeholder*="name" i]', displayName); }
  const joinSel = ['button:has-text("Join now")','button:has-text("Join")','button:has-text("Ask to join")'];
  for (const s of joinSel) { if (await page.locator(s).count() > 0) { await page.click(s); break; } }
  await page.waitForTimeout(8000);

  try { await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Option+c' : 'Control+Alt+c'); await page.waitForTimeout(500); await page.keyboard.type('📌 Note Taker Bot is recording audio locally for minutes.'); await page.keyboard.press('Enter'); } catch {}

  const writeStream = fs.createWriteStream(outWebm, { flags: 'a' });
  await page.exposeFunction('___onAudioChunk', async (u8) => { const buf = Buffer.from(u8); writeStream.write(buf); });
  await page.exposeFunction('___onRecorderStop', async () => { writeStream.end(); });

  console.log('\n========================================');
  console.log('IMPORTANT: Screen share dialog will appear!');
  console.log('1. Select the CHROME TAB with the meeting');
  console.log('2. CHECK the "Share audio" or "Share tab audio" box');
  console.log('3. Click Share');
  console.log('========================================\n');
  
  await page.waitForTimeout(2000);
  
  console.log('Start tab audio capture...');
  const started = await page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ 
        video: { displaySurface: 'browser' }, 
        audio: { 
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        preferCurrentTab: true
      });
      const tracks = stream.getAudioTracks(); 
      console.log('Audio tracks found:', tracks.length);
      if (!tracks || !tracks.length) { 
        console.warn('No audio tracks - did you check "Share audio"?'); 
        return false; 
      }
      const audioOnly = new MediaStream(); 
      tracks.forEach(t => audioOnly.addTrack(t));
      const rec = new MediaRecorder(audioOnly, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
      rec.ondataavailable = async ev => { if (ev.data && ev.data.size > 0) { const buf = new Uint8Array(await ev.data.arrayBuffer()); await window.___onAudioChunk(Array.from(buf)); } };
      rec.onstop = async () => { await window.___onRecorderStop(); };
      rec.start(1000); window.___meetRec = rec; 
      console.log('Recording started with audio!');
      return true;
    } catch (e) { console.error('getDisplayMedia failed:', e); return false; }
  });
  if (!started) { console.error('Could not start tab audio capture - make sure you selected "Share audio"'); await browser.close(); process.exit(2); }

  // Send confirmation message in chat
  try { 
    await page.waitForTimeout(2000);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Option+c' : 'Control+Alt+c'); 
    await page.waitForTimeout(500); 
    await page.keyboard.type('✅ Recording started successfully! Audio is being captured.'); 
    await page.keyboard.press('Enter');
    console.log('✅ Sent recording confirmation message to chat');
  } catch (e) { 
    console.log('⚠️  Could not send chat message (chat might be disabled)'); 
  }

  const maxMs = maxMinutes * 60 * 1000; const start = Date.now();
  let aloneCount = 0;
  console.log(`Recording for up to ${maxMinutes} minutes. Checking participants every 5 seconds...`);
  
  while (Date.now() - start < maxMs) { 
    await page.waitForTimeout(5000); 
    
    // Check if meeting ended (leave button gone)
    const leaveCount = await page.locator('[aria-label*="Leave call"], [aria-label*="End call"]').count(); 
    if (leaveCount === 0 && Date.now() - start > 30000) { 
      console.log('Meeting ended (no leave button detected)'); 
      break; 
    }
    
    // Check if bot should leave (alone or meeting ended)
    let shouldLeave;
    try {
      shouldLeave = await page.evaluate(() => {
        const bodyText = document.body.innerText;
        
        // Method 1: Check for explicit alone messages
        if (bodyText.includes("You're the only one here") || 
            bodyText.includes("You are the only one here") ||
            bodyText.includes("waiting for others to join") ||
            bodyText.includes("Return to home screen")) {
          return { alone: true, reason: "Explicit alone message detected" };
        }
        
        // Method 2: Check participant count button
        const participantBtns = document.querySelectorAll('[aria-label*="participant" i], [aria-label*="Show everyone" i], [data-tooltip*="participant" i]');
        for (const btn of participantBtns) {
          const text = btn.textContent.trim();
          // Match exactly "1" but not "10", "11", etc.
          if (text === '1' || text === '(1)' || text.match(/^\(?\s*1\s*\)?$/)) {
            return { alone: true, reason: `Participant count: ${text}` };
          }
        }
        
        // Method 3: Count all participant elements
        const participants = document.querySelectorAll('[data-participant-id], [jsname][data-requested-participant-id]');
        const participantCount = participants.length;
        
        // If only 1 participant (the bot itself), we're alone
        if (participantCount <= 1) {
          return { alone: true, reason: `Only ${participantCount} participant (bot itself)` };
        }
        
        return { alone: false, reason: `${participantCount} participants in meeting` };
      });
    } catch (e) {
      console.log('⚠️  Error checking participants:', e.message);
      shouldLeave = { alone: false, reason: 'Error checking, assuming not alone' };
    }
    
    const isAlone = shouldLeave.alone;
    
    // Always log participant status for debugging
    console.log(`👥 ${shouldLeave.reason}`);
    
    if (isAlone) {
      aloneCount++;
      console.log(`⚠️  Bot is alone! (${aloneCount}/3 checks) - will leave in ${(3-aloneCount)*5} seconds`);
      if (aloneCount >= 3) {
        console.log('✅ No other participants for 15 seconds, leaving meeting...');
        break;
      }
    } else {
      if (aloneCount > 0) {
        console.log(`✓ Others joined, resetting alone counter`);
      }
      aloneCount = 0; // Reset if others join
    }
    
    // Log progress every minute
    const elapsed = Math.floor((Date.now() - start) / 60000);
    if (elapsed > 0 && (Date.now() - start) % 60000 < 5000) {
      console.log(`Recording in progress... ${elapsed} minutes elapsed`);
    }
  }
  
  if (Date.now() - start >= maxMs) {
    console.log(`⏰ Maximum duration (${maxMinutes} minutes) reached, leaving meeting...`);
  }
  await page.evaluate(() => { try { window.___meetRec && window.___meetRec.stop(); } catch {} });
  await page.waitForTimeout(1000);
  try { await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Option+h' : 'Control+Alt+h'); } catch {}
  await browser.close(); console.log('Saved recording to', outWebm); process.exit(0);
})().catch(e => { console.error('Bot error:', e); process.exit(1); });