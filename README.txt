KurdStrike Pro  (offline vs bots  +  Wi-Fi multiplayer)

APK: upload this zip to the GitHub repo -> Actions builds KurdStrikePro-APK.

WI-FI MULTIPLAYER
1. On ONE device (PC, or phone with Termux + nodejs) run:   node server.js
   It prints the address, e.g. http://192.168.1.5:3000
2. Every player (same Wi-Fi) either opens that address in a browser, or in the app
   types 192.168.1.5:3000 in the "Wi-Fi" panel, picks the same room code and taps connect.
3. Teams are balanced automatically, first team to 15 kills wins, respawn after 3 seconds.
