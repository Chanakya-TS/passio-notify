# PassioNotify - Bus Arrival Notifications

A simple web application that sends push notifications when buses are approaching your selected stop, using PassioGO API for real-time bus tracking.

## Features

- Select from available bus stops
- Push notifications when buses are approaching (3-8 minutes away)
- Works even when browser tab is closed
- Simple, responsive design

## Setup

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Generate VAPID keys for push notifications**:
   ```bash
   npx web-push generate-vapid-keys
   ```

3. **Update server configuration**:
   - Replace `YOUR_PUBLIC_VAPID_KEY` and `YOUR_PRIVATE_VAPID_KEY` in `server.js` with the keys generated above
   - Update `SYSTEM_ID` in `server.js` with your university's PassioGO system ID
   - Update the email in `webpush.setVapidDetails()` with your email

4. **Install PassioGO Python package** (optional, for real data):
   ```bash
   pip install passiogo
   ```

## Usage

1. **Start the server**:
   ```bash
   npm start
   ```
   For development with auto-reload:
   ```bash
   npm run dev
   ```

2. **Open your browser** and go to `http://localhost:3000`

3. **Select a bus stop** from the dropdown

4. **Enable notifications** and allow browser notifications when prompted

5. **You'll receive push notifications** when buses are approaching your selected stop!

## How It Works

1. **Frontend**: Simple HTML/CSS/JavaScript interface with service worker for push notifications
2. **Backend**: Express server that polls PassioGO API every 30 seconds
3. **Bus Tracking**: Calculates distance between buses and your selected stop
4. **Notifications**: Sends push notification when bus is 3-8 minutes away

## Configuration

- **Monitoring frequency**: Adjust the interval in `server.js` (currently 30 seconds)
- **Notification timing**: Modify the time range for notifications (currently 3-8 minutes)
- **Search radius**: Change the distance for nearby vehicle detection (currently 2km)

## Finding Your System ID

To find your university's PassioGO system ID:

1. Visit your university's PassioGO website (usually `[university].passiogo.com`)
2. Check the network tab in browser developer tools for API calls
3. Look for calls to PassioGO API that include your system ID
4. Or contact your university's transportation department

## Production Deployment

- Use a proper database instead of in-memory storage for subscriptions
- Set up HTTPS (required for push notifications)
- Configure environment variables for sensitive data
- Consider rate limiting and error handling improvements
- Monitor API usage to respect PassioGO's limits

## Troubleshooting

- **No notifications**: Check that notifications are enabled in your browser settings
- **Empty stop list**: Verify your system ID is correct and PassioGO API is accessible
- **Python errors**: Make sure Python and the `passiogo` package are installed correctly
- **VAPID errors**: Ensure you've generated and properly configured VAPID keys