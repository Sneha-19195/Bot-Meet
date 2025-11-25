import os
import requests
from dotenv import load_dotenv

load_dotenv()

gemini_key = os.getenv('GEMINI_API_KEY')
print(f"Testing Gemini API...")

# Test generation
url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}"
payload = {
    "contents": [{
        "parts": [{"text": "Summarize this meeting: John discussed the new project timeline. Sarah agreed to deliver by Friday. Action: John will send the proposal."}]
    }]
}

response = requests.post(url, json=payload, timeout=30)
print(f"Status: {response.status_code}")
if response.status_code == 200:
    result = response.json()
    summary = result.get('candidates', [{}])[0].get('content', {}).get('parts', [{}])[0].get('text', '')
    print(f"✅ SUCCESS!\nSummary: {summary}")
else:
    print(f"❌ ERROR: {response.text}")
