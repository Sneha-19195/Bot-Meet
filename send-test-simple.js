// Send a simple test email
import { google } from 'googleapis';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET
);

oauth2Client.setCredentials(JSON.parse(fs.readFileSync('token_gmail.json', 'utf8')));
const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

const from = process.env.GOOGLE_EMAIL;
const to = 'sneha.a@station-s.org';

console.log(`Sending simple test email from ${from} to ${to}...`);

const message = [
  `From: ${from}`,
  `To: ${to}`,
  `Subject: Test Email from Notes Bot`,
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<h1>Test Email</h1><p>If you receive this, Gmail API is working!</p><p>Time: ' + new Date().toLocaleString() + '</p>'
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
.then((response) => {
  console.log('✅ Email sent successfully!');
  console.log('Message ID:', response.data.id);
  console.log('\nPlease check:');
  console.log('1. Inbox of sneha.a@station-s.org');
  console.log('2. Spam/Junk folder');
  console.log('3. Wait 1-2 minutes for delivery');
})
.catch(e => {
  console.error('❌ Email failed:', e.message);
  if (e.message.includes('Daily Limit')) {
    console.log('\n⚠️  Gmail daily sending limit reached. Try again tomorrow.');
  }
});
