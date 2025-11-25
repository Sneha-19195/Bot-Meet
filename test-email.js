// Test email sending with latest meeting minutes
import fs from 'fs';
import { google } from 'googleapis';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET,
  process.env.GMAIL_REDIRECT_URI
);

const TOKEN_PATH = path.join(process.cwd(), 'token_gmail.json');
const tokens = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
oauth2Client.setCredentials(tokens);

// Find latest meeting minutes
const files = fs.readdirSync('joiner/recordings').filter(f => f.endsWith('.mom.json'));
if (!files.length) {
  console.error('No meeting minutes found!');
  process.exit(1);
}

const latest = files.sort().reverse()[0];
const momPath = path.join('joiner/recordings', latest);
const mom = JSON.parse(fs.readFileSync(momPath, 'utf8'));

console.log('📧 Sending test email...');
console.log('Subject:', mom.subject);
console.log('To:', process.env.FALLBACK_RECIPIENTS);

const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
const from = process.env.GOOGLE_EMAIL;
const to = process.env.FALLBACK_RECIPIENTS;

const message = [
  `From: ${from}`,
  `To: ${to}`,
  `Subject: ${mom.subject}`,
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  mom.emailBody
].join('\r\n');

const encodedMessage = Buffer.from(message)
  .toString('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '');

gmail.users.messages.send({
  userId: 'me',
  requestBody: { raw: encodedMessage }
})
.then(() => {
  console.log('✅ Email sent successfully!');
  console.log('Check your inbox:', to);
})
.catch(e => {
  console.error('❌ Email failed:', e.message);
  process.exit(1);
});
