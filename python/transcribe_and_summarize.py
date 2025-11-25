import sys, os, json, re, datetime, subprocess, requests
AUDIO_PATH = sys.argv[1] if len(sys.argv) > 1 else None
if not AUDIO_PATH or not os.path.exists(AUDIO_PATH):
    print("Usage: python python/transcribe_and_summarize.py <audio.wav>", file=sys.stderr); sys.exit(2)

# If input is already .wav, use it directly; otherwise convert
if AUDIO_PATH.endswith('.wav'):
    wav_path = AUDIO_PATH
else:
    # Replace any audio extension with .wav
    wav_path = re.sub(r'\.(webm|m4a|mp3|mp4|ogg)$', '.wav', AUDIO_PATH, flags=re.IGNORECASE)
    if wav_path == AUDIO_PATH:  # No extension matched, append .wav
        wav_path = AUDIO_PATH + '.wav'
    cmd = ['ffmpeg','-y','-i',AUDIO_PATH,'-ac','1','-ar','16000', wav_path]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
from faster_whisper import WhisperModel
model_size = os.getenv('WHISPER_MODEL','medium'); device = os.getenv('WHISPER_DEVICE','auto'); compute_type = 'int8' if device!='cuda' else 'float16'
model = WhisperModel(model_size, device='cuda' if device=='cuda' else 'cpu', compute_type=compute_type)

# Force English language for better accuracy in business meetings
segments, info = model.transcribe(wav_path, vad_filter=True, beam_size=5, language='en')
detected_lang = 'en'
print(f"Transcribing in English", file=sys.stderr)
lines = []
for seg in segments:
    ts = f"{int(seg.start//60):02d}:{int(seg.start%60):02d}"; te = f"{int(seg.end//60):02d}:{int(seg.end%60):02d}"; lines.append(f"[{ts}-{te}] {seg.text.strip()}")
transcript = "\n".join(lines)
def generate_summary_with_gemini(transcript_text, language_code='en'):
    """Generate meeting summary using Gemini API"""
    gemini_key = os.getenv('GEMINI_API_KEY', '')
    if not gemini_key:
        return "Summary unavailable - Gemini API key not configured."
    
    try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}"
        prompt = f"""Analyze this meeting transcript and provide a concise summary in English covering:
1. Main topics discussed
2. Key decisions made
3. Action items and next steps
4. Important points raised

Note: The transcript may contain multiple languages (English, Hindi, Odia, etc.). Please understand the content and provide the summary in clear English.

Keep the summary clear, professional, and under 300 words.

Transcript:
{transcript_text}"""
        
        payload = {
            "contents": [{
                "parts": [{"text": prompt}]
            }]
        }
        
        response = requests.post(url, json=payload, timeout=30)
        if response.status_code == 200:
            result = response.json()
            summary = result.get('candidates', [{}])[0].get('content', {}).get('parts', [{}])[0].get('text', '')
            return summary.strip() if summary else "Summary generation failed."
        else:
            print(f"Gemini API error: {response.status_code} - {response.text}", file=sys.stderr)
            return "Summary generation failed - API error."
    except Exception as e:
        print(f"Gemini API exception: {str(e)}", file=sys.stderr)
        return f"Summary generation failed - {str(e)}"

# Generate summary using Gemini (pass detected language for context)
summary = generate_summary_with_gemini(transcript, detected_lang)
meeting_title = os.getenv('SUBJECT_OVERRIDE', 'Meeting Minutes')
when = datetime.datetime.now().strftime('%B %d, %Y at %I:%M %p')

# Calculate meeting duration from transcript
lines_list = transcript.split('\n')
if lines_list:
    first_time = lines_list[0].split(']')[0].replace('[','').split('-')[0].strip()
    last_time = lines_list[-1].split(']')[0].replace('[','').split('-')[1].strip() if '-' in lines_list[-1] else first_time
    duration_str = f"{first_time} to {last_time}"
else:
    duration_str = "N/A"

# Get recipients list
rec_csv = os.getenv('RECIPIENTS_CSV','').strip()
if rec_csv: 
    recipients = [x.strip() for x in rec_csv.split(',') if x.strip()]
else:
    recipients = [x.strip() for x in os.getenv('FALLBACK_RECIPIENTS','').split(',') if x.strip()]

# Extract participant names from email addresses
participant_names = []
for email in recipients:
    # Extract name from email (e.g., "madu@example.com" -> "Madu")
    name_part = email.split('@')[0]
    # Capitalize first letter
    name = name_part.replace('.', ' ').title()
    participant_names.append(name)

# Create beautiful HTML email
email_html = f"""
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <style>
        body {{ font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 800px; margin: 0 auto; padding: 20px; }}
        .header {{ background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; border-radius: 10px; margin-bottom: 30px; }}
        .header h1 {{ margin: 0; font-size: 28px; }}
        .header p {{ margin: 5px 0 0 0; opacity: 0.9; }}
        .section {{ background: #f8f9fa; padding: 20px; border-radius: 8px; margin-bottom: 20px; border-left: 4px solid #667eea; }}
        .section h2 {{ margin-top: 0; color: #667eea; font-size: 20px; }}
        .info-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 15px; margin-bottom: 20px; }}
        .info-box {{ background: white; padding: 15px; border-radius: 8px; border: 1px solid #e0e0e0; }}
        .info-box strong {{ color: #667eea; display: block; margin-bottom: 5px; }}
        ul {{ padding-left: 20px; }}
        li {{ margin-bottom: 8px; }}
        .action-item {{ background: #fff3cd; padding: 10px; border-radius: 5px; margin-bottom: 8px; border-left: 3px solid #ffc107; }}
        .decision-item {{ background: #d4edda; padding: 10px; border-radius: 5px; margin-bottom: 8px; border-left: 3px solid #28a745; }}
        .transcript {{ background: white; padding: 20px; border-radius: 8px; border: 1px solid #e0e0e0; white-space: pre-wrap; font-family: 'Courier New', monospace; font-size: 13px; max-height: 500px; overflow-y: auto; }}
        .footer {{ text-align: center; color: #666; font-size: 12px; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e0e0e0; }}
        .badge {{ display: inline-block; background: #667eea; color: white; padding: 3px 8px; border-radius: 12px; font-size: 11px; margin-left: 5px; }}
    </style>
</head>
<body>
    <div class="header">
        <h1>📝 {meeting_title}</h1>
        <p>{when}</p>
    </div>
    
    <div class="info-grid">
        <div class="info-box">
            <strong>📅 Date & Time</strong>
            {when}
        </div>
        <div class="info-box">
            <strong>⏱️ Duration</strong>
            {duration_str}
        </div>
        <div class="info-box">
            <strong>👥 Participants</strong>
            {len(recipients)} attendees
        </div>
        <div class="info-box">
            <strong>🤖 Recorded By</strong>
            Notes Bot
        </div>
    </div>
    
    <div class="section">
        <h2>👥 Participants</h2>
        <ul>
            {''.join(f'<li>{name} ({email})</li>' for name, email in zip(participant_names, recipients)) if recipients else '<li>No participants listed</li>'}
        </ul>
    </div>
    
    <div class="section">
        <h2>📝 Summary of the Call</h2>
        <div style="background: white; padding: 15px; border-radius: 8px; border: 1px solid #e0e0e0; white-space: pre-wrap;">{summary}</div>
    </div>
    
    <div class="section">
        <h2>📄 Full Transcript</h2>
        <div class="transcript">{transcript}</div>
    </div>
    
    <div class="footer">
        <p>🤖 This meeting summary was automatically generated by Notes Bot</p>
        <p>Generated on {datetime.datetime.now().strftime('%B %d, %Y at %I:%M %p')}</p>
    </div>
</body>
</html>
"""
# Create clean TXT format
txt_content = f"""
{'='*80}
MEETING MINUTES
{'='*80}

Title: {meeting_title}
Date & Time: {when}
Duration: {duration_str}
Participants: {len(recipients)} attendees

{'='*80}
PARTICIPANTS
{'='*80}
{chr(10).join(f'  • {name} ({email})' for name, email in zip(participant_names, recipients)) if recipients else '  No participants listed'}

{'='*80}
SUMMARY OF THE CALL
{'='*80}
{summary}

{'='*80}
FULL TRANSCRIPT
{'='*80}
{transcript}

{'='*80}
Generated by Notes Bot on {datetime.datetime.now().strftime('%B %d, %Y at %I:%M %p')}
{'='*80}
"""

# Save TXT file
txt_path = AUDIO_PATH.replace('.webm','.txt').replace('.wav','.txt')
open(txt_path,'w',encoding='utf-8').write(txt_content)
print("Saved TXT:", txt_path)

# Save JSON with all data
out_json = { 
    "subject": f"{meeting_title} - {when}", 
    "emailBody": email_html, 
    "recipients": recipients,
    "participantNames": participant_names,
    "transcriptPath": wav_path,
    "duration": duration_str,
    "participantCount": len(recipients),
    "summary": summary,
    "txtPath": txt_path
}
mom_json_path = AUDIO_PATH.replace('.webm','.mom.json').replace('.wav','.mom.json')
open(mom_json_path,'w',encoding='utf-8').write(json.dumps(out_json, indent=2))
print("Saved JSON:", mom_json_path)
