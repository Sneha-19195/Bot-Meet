// Check recently sent emails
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

console.log('Checking sent emails from notes@station-s.org...\n');

gmail.users.messages.list({
  userId: 'me',
  maxResults: 10,
  q: 'from:me'
})
  .then(async res => {
    if (!res.data.messages || res.data.messages.length === 0) {
      console.log('No sent emails found.');
      return;
    }

    console.log(`Found ${res.data.messages.length} sent emails:\n`);

    for (const m of res.data.messages) {
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id: m.id,
        format: 'metadata',
        metadataHeaders: ['Subject', 'To', 'Date']
      });

      const headers = msg.data.payload.headers;
      const subject = headers.find(h => h.name === 'Subject')?.value || 'No subject';
      const to = headers.find(h => h.name === 'To')?.value || 'Unknown';
      const date = headers.find(h => h.name === 'Date')?.value || 'Unknown date';

      console.log(`📧 ${subject}`);
      console.log(`   To: ${to}`);
      console.log(`   Date: ${date}`);``
      console.log('');
    }
  })
  .catch(e => {
    console.error('❌ Error:', e.message);
  });
