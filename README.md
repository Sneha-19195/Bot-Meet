# Meet Minutes Bot — AWS-ready (Google Meet only)
## Local quick start
npm install
python -m pip install -r python/requirements.txt
cp .env.example .env   # fill GOOGLE_EMAIL/PASSWORD, GMAIL_* and FALLBACK_RECIPIENTS
npm start              # then open http://localhost:3000/oauth2/init to authorize
# Manual test:
curl -X POST http://localhost:3000/join -H "Content-Type: application/json" -d '{ "meetUrl": "https://meet.google.com/aaa-bbbb-ccc", "minutes": 15 }'

## AWS (Ubuntu 22.04) minimal headful setup
sudo apt update && sudo apt install -y curl git unzip ffmpeg xvfb libnss3 libasound2 fonts-liberation xdg-desktop-portal xdg-desktop-portal-gtk pipewire wireplumber
curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash - && sudo apt install -y nodejs python3-pip
unzip meetbot_v5_aws.zip && cd meetbot_v5_aws
npm install && python3 -m pip install -r python/requirements.txt
cp .env.example .env && nano .env
export DISPLAY=:1; Xvfb :1 -screen 0 1280x800x24 &
pipewire &
wireplumber &
npm start
