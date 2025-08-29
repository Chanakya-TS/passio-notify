const express = require('express');
const webpush = require('web-push');
const cors = require('cors');
const path = require('path');
const PassioGoClient = require('./passiogo-client');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// VAPID keys for web push (generate your own)
const vapidKeys = {
  publicKey: 'BLZ4as3HL0aPo9zJf20-T8Bs6lbIyYsXXemTo8X31tp4mjykYmDKQBstziWoTCJ7plU8OAIjO5zcxM33jyzeZ1Y',
  privateKey: 'pjK5Uisr8bVCGSyp7BvO0vMGrtl9CnwLcdzhonUarDg'
};

webpush.setVapidDetails(
  'mailto:your-email@example.com',
  vapidKeys.publicKey,
  vapidKeys.privateKey
);

// Store subscriptions (in production, use a database)
let subscriptions = [];

// Initialize PassioGO client for University of Alabama
const SYSTEM_ID = 240; // University of Alabama's PassioGO system ID
const passioClient = new PassioGoClient(SYSTEM_ID);

// Routes
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/vapid-public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/subscribe', (req, res) => {
  const subscription = req.body;
  
  // Remove any existing subscription with the same endpoint to prevent duplicates
  subscriptions = subscriptions.filter(sub => sub.endpoint !== subscription.endpoint);
  
  // Add the new subscription
  subscriptions.push(subscription);
  console.log('Subscription added/updated, total subscribers:', subscriptions.length);
  res.status(201).json({ message: 'Subscription added' });
});

app.post('/unsubscribe', (req, res) => {
  const subscription = req.body;
  subscriptions = subscriptions.filter(sub => sub.endpoint !== subscription.endpoint);
  res.json({ message: 'Subscription removed' });
});

// Get stops for Lark Tuscaloosa route only
app.get('/api/stops', async (req, res) => {
  try {
    console.log('Fetching stops...');
    const stops = await passioClient.getStops();
    console.log('Stops received:', typeof stops, 'Is array:', Array.isArray(stops));
    
    // Ensure we have an array
    if (!Array.isArray(stops)) {
      console.error('Stops is not an array:', stops);
      return res.status(500).json({ error: 'Invalid stops data' });
    }
    
    // Filter for the specific Lark Tuscaloosa route stops
    const larkRouteStops = stops.filter(stop => 
      stop.name && (
        stop.name.includes('Lloyd Hall (Northbound)') ||
        stop.name.includes('Lloyd Hall (Southbound)') ||
        stop.name.includes('Lark Tuscaloosa') ||
        stop.name.includes('Lark')
      )
    );
    
    // Prioritize the main two stops
    const mainStops = larkRouteStops.filter(stop => 
      stop.name.includes('Lloyd Hall (Northbound)') ||
      stop.name.includes('Lark Tuscaloosa')
    );
    
    // Return main stops if found, otherwise all Lark route stops
    const result = mainStops.length > 0 ? mainStops : larkRouteStops;
    console.log('Returning stops:', result.length, 'stops');
    res.json(result);
    
  } catch (error) {
    console.error('Error fetching stops:', error);
    res.status(500).json({ error: 'Failed to fetch stops', details: error.message });
  }
});

// Send notification to all subscribers
async function sendNotification(message) {
  const payload = JSON.stringify({
    title: 'Bus Approaching!',
    body: message,
    icon: '/icon.png',
    badge: '/badge.png',
    tag: `bus-notification-${Date.now()}` // Unique tag to prevent duplicate notifications
  });

  console.log(`Sending notification to ${subscriptions.length} subscribers: ${message}`);

  const promises = subscriptions.map(subscription => {
    return webpush.sendNotification(subscription, payload)
      .catch(err => {
        console.error('Error sending notification:', err);
        // Remove invalid subscriptions
        subscriptions = subscriptions.filter(sub => sub.endpoint !== subscription.endpoint);
      });
  });

  await Promise.all(promises);
}

// Monitoring state
let monitoring = false;
let monitoringInterval = null;
let currentStopId = null;
let currentStopData = null;
let approachingNotificationSent = false; // Track if approaching notification was sent
let arrivedNotificationSent = false; // Track if arrived notification was sent

app.post('/start-monitoring', async (req, res) => {
  const { stopId } = req.body;
  
  try {
    // Get stop data
    const stops = await passioClient.getStops();
    currentStopData = stops.find(stop => stop.id == stopId);
    
    if (!currentStopData) {
      return res.status(400).json({ error: 'Stop not found' });
    }

    currentStopId = stopId;
    monitoring = true;
    approachingNotificationSent = false; // Reset notification flags when starting new monitoring
    arrivedNotificationSent = false;
    
    console.log(`Started monitoring stop: ${currentStopData.name}`);
    console.log('[DEBUG] Setting up monitoring interval...');
    
    // Start monitoring loop
    monitoringInterval = setInterval(async () => {
      if (!monitoring) {
        console.log('[DEBUG] Monitoring stopped, exiting interval');
        return;
      }
      
      console.log(`[DEBUG] Monitoring check started for ${currentStopData.name}`);
      
      try {
        // Get ALL vehicles to find Lark Tuscaloosa buses
        const allVehicles = await passioClient.getVehicles();
        
        // Find all buses on Lark Tuscaloosa route
        const larkBuses = allVehicles.filter(vehicle => 
          vehicle.route && vehicle.route.toLowerCase().includes('lark') && 
          vehicle.route.toLowerCase().includes('tuscaloosa')
        );

        console.log(`[DEBUG] Found ${larkBuses.length} buses on Lark Tuscaloosa route:`);
        larkBuses.forEach(bus => {
          const serviceStatus = bus.outOfService ? 'OUT OF SERVICE' : 'In Service';
          const busSpeed = parseFloat(bus.speed) || 0;
          
          if (bus.lat === 0 || bus.lng === 0 || bus.lat === null || bus.lng === null) {
            console.log(`[DEBUG] Bus ID: ${bus.id || bus.name}, Status: ${serviceStatus}, Location: NO GPS DATA (Lat ${bus.lat}, Lng ${bus.lng}), Speed: ${busSpeed.toFixed(1)} km/h, Route: "${bus.route}"`);
          } else {
            const distance = passioClient.calculateDistance(
              currentStopData.lat, currentStopData.lng,
              bus.lat, bus.lng
            );
            console.log(`[DEBUG] Bus ID: ${bus.id || bus.name}, Status: ${serviceStatus}, Location: Lat ${bus.lat}, Lng ${bus.lng}, Distance: ${Math.round(distance)}m, Speed: ${busSpeed.toFixed(1)} km/h, Route: "${bus.route}"`);
          }
        });

        if (larkBuses.length === 0) {
          console.log(`[DEBUG] No buses found on Lark Tuscaloosa route. All routes currently active:`);
          allVehicles.forEach((bus, index) => {
            if (index < 10) { // Show first 10 buses to avoid spam
              console.log(`[DEBUG] Bus ${bus.id || bus.name}: "${bus.route}"`);
            }
          });
        }

        // Check for buses near the stop
        const nearBuses = larkBuses.filter(bus => {
          // Skip buses with invalid GPS
          if (bus.lat === 0 || bus.lng === 0) return false;
          return true;
        });

        if (nearBuses.length > 0) {
          const bus = nearBuses[0];
          const distance = passioClient.calculateDistance(
            currentStopData.lat, currentStopData.lng,
            bus.lat, bus.lng
          );
          const distanceInMeters = Math.round(distance);

          // First notification: Bus approaching (within 250 meters)
          if (distance <= 250 && !approachingNotificationSent) {
            const message = `Lark Tuscaloosa bus ${bus.id || bus.name} is approaching ${currentStopData.name} - only ${distanceInMeters}m away!`;
            await sendNotification(message);
            console.log('Approaching notification sent:', message);
            approachingNotificationSent = true;
          }

          // Check if bus is stopped near the stop (better indicator than just distance)
          const busSpeed = parseFloat(bus.speed) || 0;
          const isBusStopped = busSpeed < 2; // Less than 2 km/h is essentially stopped
          
          console.log(`[DEBUG] Bus ${bus.id || bus.name}: ${Math.round(distance)}m away, Speed: ${busSpeed.toFixed(1)} km/h, Stopped: ${isBusStopped}`);
          
          // Second notification: Bus arrived at stop (within 100m and stopped)
          if (distance <= 100 && isBusStopped && !arrivedNotificationSent) {
            const message = `🚌 Bus ${bus.id || bus.name} is here at ${currentStopData.name}! (${Math.round(distance)}m away, stopped)`;
            await sendNotification(message);
            console.log('Arrival notification sent:', message);
            arrivedNotificationSent = true;
            
            // Stop monitoring after bus arrives
            console.log('Bus has arrived - stopping monitoring automatically');
            monitoring = false;
            if (monitoringInterval) {
              clearInterval(monitoringInterval);
              monitoringInterval = null;
            }
          }
          
          // Fallback: Very close proximity (within 10 meters) regardless of speed
          else if (distance <= 10 && !arrivedNotificationSent) {
            const message = `🚌 Bus ${bus.id || bus.name} has arrived at ${currentStopData.name}!`;
            await sendNotification(message);
            console.log('Close proximity arrival notification sent:', message);
            arrivedNotificationSent = true;
            
            // Stop monitoring after bus arrives
            console.log('Bus has arrived - stopping monitoring automatically');
            monitoring = false;
            if (monitoringInterval) {
              clearInterval(monitoringInterval);
              monitoringInterval = null;
            }
          }
        }

      } catch (error) {
        console.error('Error during monitoring:', error);
      }
    }, 10000); // Check every 10 seconds
    
    res.json({ 
      message: 'Monitoring started',
      stop: currentStopData.name
    });
    
  } catch (error) {
    console.error('Error starting monitoring:', error);
    res.status(500).json({ error: 'Failed to start monitoring' });
  }
});

app.post('/stop-monitoring', (req, res) => {
  monitoring = false;
  currentStopId = null;
  currentStopData = null;
  approachingNotificationSent = false; // Reset notification flags
  arrivedNotificationSent = false;
  
  if (monitoringInterval) {
    clearInterval(monitoringInterval);
    monitoringInterval = null;
  }
  
  console.log('Stopped monitoring');
  res.json({ message: 'Monitoring stopped' });
});

app.get('/monitoring-status', (req, res) => {
  res.json({
    monitoring: monitoring,
    stopName: currentStopData ? currentStopData.name : null,
    stopId: currentStopId
  });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log('Generate VAPID keys with: npx web-push generate-vapid-keys');
});