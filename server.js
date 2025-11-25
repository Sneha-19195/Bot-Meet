import express from 'express';
import cors from 'cors';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import cron from 'node-cron';
import { google } from 'googleapis';
import fetch from 'node-fetch';

dotenv.config();

const app = express();
app.use(express.json());
app.use(cors());

const OUTPUT_DIR = process.env.OUTPUT_DIR || 'joiner/recordings';
const MAX_DURATION_MIN = parseInt(process.env.MAX_DURATION_MIN || '60', 10);
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET,
  process.env.GMAIL_REDIRECT_URI || 'http://localhost:3000/oauth2/callback'
);
const TOKEN_PATH = path.join(process.cwd(), 'token_gmail.json');
function loadTokensIfAny() { try { const tok = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); oauth2Client.setCredentials(tok); return true; } catch { return false; } }
function saveTokens(tok) { fs.writeFileSync(TOKEN_PATH, JSON.stringify(tok, null, 2)); }

app.get('/oauth2/init', (req, res) => {
  const scopes = ['https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/calendar.readonly','https://www.googleapis.com/auth/userinfo.email'];
  const url = oauth2Client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: scopes });
  res.json({ url });
});
app.get('/oauth2/callback', async (req, res) => {
  const { code } = req.query; const { tokens } = await oauth2Client.getToken(code); saveTokens(tokens); oauth2Client.setCredentials(tokens);
  res.send('Google OAuth successful. You can close this tab.');
});

const joining = new Map();
const completedMeetings = new Set(); // Track meetings that already finished
const meetingQueue = []; // Queue for concurrent meetings
let isProcessingQueue = false;

async function processMeetingQueue() {
  if (isProcessingQueue || meetingQueue.length === 0) return;
  
  isProcessingQueue = true;
  const meeting = meetingQueue.shift();
  
  console.log(`\n📅 Processing meeting from queue (${meetingQueue.length} remaining)`);
  console.log(`   Meeting: ${meeting.subjectOverride || 'Untitled'}`);
  console.log(`   URL: ${meeting.meetUrl}`);
  
  await joinMeeting(meeting.meetUrl, meeting.minutes, meeting.recipients, meeting.subjectOverride);
  
  isProcessingQueue = false;
  
  // Process next meeting in queue
  if (meetingQueue.length > 0) {
    console.log(`\n⏭️  Moving to next meeting in queue...`);
    setTimeout(() => processMeetingQueue(), 5000); // 5 second delay between meetings
  }
}

async function joinMeeting(meetUrl, minutes, recipients, subjectOverride) {
  return new Promise((resolve) => {
    if (joining.get(meetUrl)) {
      console.log('Already joining this meeting, skipping');
      resolve();
      return;
    }
    joining.set(meetUrl, true);

    const child = spawn(process.execPath, ['joiner/bot.js', meetUrl, `${minutes}`], { cwd: process.cwd(), env: process.env, stdio: ['ignore','pipe','pipe'] });
    let log = '';
    child.stdout.on('data', d => { log += d.toString(); process.stdout.write(d); });
    child.stderr.on('data', d => { log += d.toString(); process.stderr.write(d); });
    child.on('exit', async (code) => {
      joining.delete(meetUrl);
      completedMeetings.add(meetUrl); // Mark as completed to prevent rejoining
      setTimeout(() => completedMeetings.delete(meetUrl), 2*60*60*1000); // Clear after 2 hours
      
      if (code !== 0) { 
        console.error('Bot failed:', log); 
        resolve();
        return; 
      }
      
      const files = fs.readdirSync(OUTPUT_DIR).filter(f => f.endsWith('.webm')).map(f => path.join(OUTPUT_DIR, f));
      if (!files.length) { console.error('No recording found'); return; }
      const latest = files.sort((a,b)=>fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];

      console.log('Starting transcription for:', latest);
      const envPy = { ...process.env };
      if (recipients && recipients.length) envPy.RECIPIENTS_CSV = recipients.join(',');
      if (subjectOverride) envPy.SUBJECT_OVERRIDE = subjectOverride;

      const py = spawn('python3', ['python/transcribe_and_summarize.py', latest], { cwd: process.cwd(), env: envPy, stdio: ['ignore','pipe','pipe'] });
      let pyOut = '', pyErr = '';
      py.stdout.on('data', d => { pyOut += d.toString(); process.stdout.write(d); });
      py.stderr.on('data', d => { pyErr += d.toString(); process.stderr.write(d); });
      py.on('exit', async (pc) => {
        if (pc !== 0) { console.error('Transcription failed:', pyErr); return; }
        const momJsonPath = latest.replace(/\.webm$/, '.mom.json');
        if (!fs.existsSync(momJsonPath)) { console.error('MOM file missing'); return; }
        
        const mom = JSON.parse(fs.readFileSync(momJsonPath,'utf8'));
        const rcpts = recipients && recipients.length ? recipients :
          (mom.recipients && mom.recipients.length ? mom.recipients : (process.env.FALLBACK_RECIPIENTS || '').split(',').map(s=>s.trim()).filter(Boolean));
        
        if (!rcpts || !rcpts.length) {
          console.error('No recipients found for email');
          return;
        }
        
        console.log('Sending email to:', rcpts.join(', '));
        try { 
          await sendGmail(mom.subject, mom.emailBody, rcpts); 
          console.log('✅ Email sent successfully!');
        } catch (e) { 
          console.error('❌ Email failed:', e.message); 
        }
        
        resolve();
      });
    });
  });
}

app.post('/join', async (req, res) => {
  try {
    const meetUrl = (req.body && req.body.meetUrl) || process.env.MEET_URL;
    const minutes = (req.body && req.body.minutes) || MAX_DURATION_MIN;
    const recipients = (req.body && req.body.recipients) || null;
    const subjectOverride = (req.body && req.body.subject) || null;
    
    if (!meetUrl) return res.status(400).json({ error: 'meetUrl required' });
    
    // Check if already in queue or joining
    if (joining.get(meetUrl) || meetingQueue.some(m => m.meetUrl === meetUrl)) {
      return res.json({ ok: true, skipped: 'already in queue or joining' });
    }
    
    // Check if bot is currently busy
    if (isProcessingQueue || joining.size > 0) {
      console.log(`\n⏸️  Bot is busy, adding meeting to queue`);
      console.log(`   Meeting: ${subjectOverride || 'Untitled'}`);
      console.log(`   Queue position: ${meetingQueue.length + 1}`);
      
      meetingQueue.push({ meetUrl, minutes, recipients, subjectOverride });
      return res.json({ ok: true, queued: true, position: meetingQueue.length });
    }
    
    // Bot is free, join immediately
    res.json({ ok: true, message: 'Joining meeting now' });
    
    // Start processing
    isProcessingQueue = true;
    await joinMeeting(meetUrl, minutes, recipients, subjectOverride);
    isProcessingQueue = false;
    
    // Check if there are queued meetings
    if (meetingQueue.length > 0) {
      processMeetingQueue();
    }
    
  } catch (e) { 
    console.error(e); 
    res.status(500).json({ error: e.message }); 
  }
});

if ((process.env.ENABLE_CALENDAR_POLL || 'true').toLowerCase() === 'true') {
  console.log('\n📅 Calendar auto-join enabled');
  console.log(`   Polling every: ${process.env.POLL_INTERVAL_CRON || '*/1 * * * *'}`);
  console.log(`   Bot email: ${process.env.GOOGLE_EMAIL}`);
  console.log(`   Waiting for calendar events...\n`);
  
  cron.schedule(process.env.POLL_INTERVAL_CRON || '*/1 * * * *', async () => {
    try {
      if (!loadTokensIfAny()) {
        console.log('⚠️  Calendar poll: No OAuth tokens found. Run /oauth2/init first.');
        return;
      }
      const cal = google.calendar({ version: 'v3', auth: oauth2Client });
      const now = new Date();
      const windowStart = new Date(now.getTime() - (parseInt(process.env.LAG_TIME_MIN||'15',10))*60000);
      const windowEnd = new Date(now.getTime() + 2*60*60*1000);
      const botEmail = (process.env.GOOGLE_EMAIL||'').toLowerCase();

      console.log(`   Time window: ${windowStart.toLocaleTimeString()} to ${windowEnd.toLocaleTimeString()}`);
      console.log(`   Looking for bot: ${botEmail}`);
      
      const res = await cal.events.list({ calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary', timeMin: windowStart.toISOString(), timeMax: windowEnd.toISOString(), singleEvents: true, orderBy: 'startTime' });
      const events = res.data.items || [];
      console.log(`📅 Calendar check: Found ${events.length} events in time window`);
      
      if (events.length > 0) {
        events.forEach(ev => {
          const attendeeEmails = (ev.attendees||[]).map(a=>a.email).join(', ');
          console.log(`   📌 "${ev.summary}" at ${new Date(ev.start.dateTime || ev.start.date).toLocaleTimeString()}`);
          console.log(`      Attendees: ${attendeeEmails || 'none'}`);
        });
      }
      for (const ev of events) {
        const attendees = (ev.attendees||[]).map(a=>a.email.toLowerCase());
        if (!attendees.includes(botEmail)) {
          console.log(`   ⏭️  Skipping "${ev.summary}" - bot not invited`);
          continue;
        }
        const meetUrl = (ev.hangoutLink || (ev.conferenceData && ev.conferenceData.entryPoints && ev.conferenceData.entryPoints.find(e=>e.entryPointType==='video')?.uri));
        if (!meetUrl) {
          console.log(`   ⏭️  Skipping "${ev.summary}" - no Meet link`);
          continue;
        }
        
        // Skip if already completed this meeting
        if (completedMeetings.has(meetUrl)) continue;
        
        // Skip if meeting already ended (check end time)
        const endMs = new Date(ev.end.dateTime || ev.end.date).getTime();
        if (now.getTime() > endMs) continue;
        
        const startMs = new Date(ev.start.dateTime || ev.start.date).getTime();
        const lead = parseInt(process.env.LEAD_TIME_MIN||'3',10)*60000;
        const timeUntilStart = Math.floor((startMs - now.getTime()) / 60000);
        
        if (now.getTime()+lead >= startMs) {
          const recipients = (ev.attendees||[]).map(a=>a.email).filter(e => e && e.toLowerCase() !== botEmail);
          const subject = ev.summary ? `Meeting Minutes - ${ev.summary}` : null;
          
          try {
            const response = await fetch('http://localhost:3000/join', { 
              method: 'POST', 
              headers: { 'Content-Type': 'application/json' }, 
              body: JSON.stringify({ meetUrl, recipients, subject }) 
            });
            const result = await response.json();
            
            if (result.skipped) {
              console.log(`   ⏭️  Skipping "${ev.summary}" - ${result.skipped}`);
            } else if (result.queued) {
              console.log(`   📥 Queued "${ev.summary}" - position ${result.position}`);
            } else {
              console.log(`   ✅ Joining "${ev.summary}" (starts in ${timeUntilStart} min)`);
            }
          } catch (e) {
            console.error(`   ❌ Failed to trigger join for "${ev.summary}":`, e.message);
          }
        } else {
          console.log(`   ⏰ Waiting for "${ev.summary}" (starts in ${timeUntilStart} min, lead time: ${process.env.LEAD_TIME_MIN||'3'} min)`);
        }
      }
    } catch (e) { console.error('❌ Calendar poll error:', e.message); }
  });
}

async function sendGmail(subject, body, recipients) {
  if (!loadTokensIfAny()) throw new Error('Gmail OAuth not initialized. Hit /oauth2/init -> authorize.');
  const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
  const from = process.env.GOOGLE_EMAIL; const to = recipients.join(', ');
  const message = [`From: ${from}`,`To: ${to}`,`Subject: ${subject}`,'MIME-Version: 1.0','Content-Type: text/html; charset=utf-8','',body].join('\r\n');
  const encodedMessage = Buffer.from(message).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/, '');
  await gmail.users.messages.send({ userId: 'me', requestBody: { raw: encodedMessage } });
}

app.get('/health', (req,res)=> res.json({status:'ok', ts:new Date().toISOString()}));

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=>console.log(`Server listening on http://localhost:${PORT}`));
