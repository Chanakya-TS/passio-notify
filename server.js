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

// Serve PWA manifest
app.get('/manifest.json', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'manifest.json'));
});

app.get('/vapid-public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/subscribe', (req, res) => {
  const subscription = req.body;
  
  // Validate subscription object
  if (!subscription || !subscription.endpoint) {
    return res.status(400).json({ error: 'Invalid subscription object' });
  }
  
  try {
    // Remove any existing subscription with the same endpoint to prevent duplicates
    subscriptions = subscriptions.filter(sub => sub.endpoint !== subscription.endpoint);
    
    // Add timestamp to track subscription age
    const subscriptionWithMeta = {
      ...subscription,
      timestamp: Date.now(),
      userAgent: req.headers['user-agent'] || 'unknown'
    };
    
    // Add the new subscription
    subscriptions.push(subscriptionWithMeta);
    console.log('Subscription added/updated, total subscribers:', subscriptions.length);
    
    res.status(201).json({ 
      message: 'Subscription added',
      timestamp: subscriptionWithMeta.timestamp
    });
  } catch (error) {
    console.error('Error processing subscription:', error);
    res.status(500).json({ error: 'Failed to process subscription' });
  }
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

// Send notification to all subscribers with enhanced error handling
async function sendNotification(message) {
  if (subscriptions.length === 0) {
    console.log('No subscribers to send notification to');
    return;
  }

  const payload = JSON.stringify({
    title: 'Bus Approaching!',
    body: message,
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-72x72.png',
    tag: `bus-notification-${Date.now()}`,
    timestamp: Date.now(),
    requireInteraction: true,
    vibrate: [200, 100, 200, 100, 200],
    data: {
      url: '/',
      timestamp: Date.now()
    },
    actions: [
      {
        action: 'open',
        title: 'Open App'
      },
      {
        action: 'close', 
        title: 'Dismiss'
      }
    ]
  });

  console.log(`Sending notification to ${subscriptions.length} subscribers: ${message}`);

  const results = [];
  const invalidSubscriptions = [];

  const promises = subscriptions.map(async (subscription, index) => {
    try {
      const result = await webpush.sendNotification(subscription, payload);
      results.push({ index, success: true, result });
      console.log(`Notification sent successfully to subscriber ${index + 1}`);
      return result;
    } catch (err) {
      console.error(`Error sending notification to subscriber ${index + 1}:`, err.message);
      
      // Check if it's a permanent error (invalid subscription)
      if (err.statusCode === 400 || err.statusCode === 410 || err.statusCode === 413) {
        console.log(`Removing invalid subscription ${index + 1} (status: ${err.statusCode})`);
        invalidSubscriptions.push(subscription);
      }
      
      results.push({ index, success: false, error: err.message });
      return null;
    }
  });

  await Promise.all(promises);
  
  // Remove invalid subscriptions
  if (invalidSubscriptions.length > 0) {
    subscriptions = subscriptions.filter(sub => 
      !invalidSubscriptions.some(invalid => invalid.endpoint === sub.endpoint)
    );
    console.log(`Removed ${invalidSubscriptions.length} invalid subscriptions. Remaining: ${subscriptions.length}`);
  }
  
  const successCount = results.filter(r => r.success).length;
  console.log(`Notification delivery summary: ${successCount}/${subscriptions.length + invalidSubscriptions.length} successful`);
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
    stopId: currentStopId,
    subscribers: subscriptions.length,
    uptime: process.uptime()
  });
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    subscribers: subscriptions.length,
    monitoring: monitoring,
    uptime: process.uptime()
  });
});

// Subscription validation endpoint
app.post('/validate-subscription', async (req, res) => {
  const { endpoint } = req.body;
  
  if (!endpoint) {
    return res.status(400).json({ error: 'Endpoint required' });
  }
  
  const subscription = subscriptions.find(sub => sub.endpoint === endpoint);
  
  if (!subscription) {
    return res.status(404).json({ valid: false, message: 'Subscription not found' });
  }
  
  // Check subscription age (consider invalid if older than 7 days)
  const age = Date.now() - (subscription.timestamp || 0);
  const maxAge = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds
  
  if (age > maxAge) {
    // Remove old subscription
    subscriptions = subscriptions.filter(sub => sub.endpoint !== endpoint);
    return res.json({ valid: false, message: 'Subscription expired', age });
  }
  
  res.json({ 
    valid: true, 
    age, 
    timestamp: subscription.timestamp,
    userAgent: subscription.userAgent 
  });
});

// Cleanup old subscriptions periodically (every hour)
setInterval(() => {
  const before = subscriptions.length;
  const maxAge = 7 * 24 * 60 * 60 * 1000; // 7 days
  const now = Date.now();
  
  subscriptions = subscriptions.filter(sub => {
    const age = now - (sub.timestamp || 0);
    return age <= maxAge;
  });
  
  const removed = before - subscriptions.length;
  if (removed > 0) {
    console.log(`Cleaned up ${removed} old subscriptions. Remaining: ${subscriptions.length}`);
  }
}, 60 * 60 * 1000); // Run every hour

// Graceful shutdown handling
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('SIGINT received, shutting down gracefully');
  process.exit(0);
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log('Generate VAPID keys with: npx web-push generate-vapid-keys');
  console.log(`PWA manifest available at: http://localhost:${PORT}/manifest.json`);
  console.log(`Health check available at: http://localhost:${PORT}/health`);
});