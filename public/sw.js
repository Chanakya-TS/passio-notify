// Cache name for offline functionality - increment version to force update
const CACHE_NAME = 'passionotify-v' + Date.now(); // Auto-versioning
const STATIC_CACHE_NAME = 'passionotify-static-v1';
const urlsToCache = [
    '/',
    '/app.js',
    '/style.css',
    '/manifest.json'
];

// Install event - cache resources
self.addEventListener('install', function(event) {
    console.log('Service Worker: Installing...');
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(function(cache) {
                console.log('Service Worker: Caching files');
                return cache.addAll(urlsToCache);
            })
            .then(() => self.skipWaiting())
    );
});

// Activate event - clean up old caches
self.addEventListener('activate', function(event) {
    console.log('Service Worker: Activating...');
    event.waitUntil(
        caches.keys().then(function(cacheNames) {
            return Promise.all(
                cacheNames.map(function(cacheName) {
                    if (cacheName !== CACHE_NAME) {
                        console.log('Service Worker: Deleting old cache:', cacheName);
                        return caches.delete(cacheName);
                    }
                })
            );
        }).then(() => self.clients.claim())
    );
});

// Fetch event - serve cached content when offline
self.addEventListener('fetch', function(event) {
    event.respondWith(
        caches.match(event.request)
            .then(function(response) {
                // Return cached version or fetch from network
                return response || fetch(event.request);
            })
    );
});

// Push event - enhanced with better error handling and logging
self.addEventListener('push', function(event) {
    console.log('Service Worker: Push event received');
    
    if (!event.data) {
        console.log('Service Worker: No data in push event');
        return;
    }
    
    try {
        const data = event.data.json();
        console.log('Service Worker: Push notification data:', data);
        
        const options = {
            body: data.body,
            icon: data.icon || '/icons/icon-192x192.png',
            badge: data.badge || '/icons/icon-72x72.png',
            vibrate: [200, 100, 200, 100, 200],
            requireInteraction: true, // Keep notification visible until user interacts
            silent: false,
            tag: data.tag || 'bus-notification', // Prevent duplicate notifications
            renotify: true, // Allow re-notification with same tag
            timestamp: Date.now(),
            data: {
                dateOfArrival: Date.now(),
                primaryKey: data.tag || '1',
                url: data.url || '/'
            },
            actions: [
                {
                    action: 'open',
                    title: 'Open App',
                    icon: '/icons/icon-72x72.png'
                },
                {
                    action: 'close',
                    title: 'Dismiss',
                    icon: '/icons/icon-72x72.png'
                }
            ]
        };
        
        event.waitUntil(
            self.registration.showNotification(data.title, options)
                .then(() => {
                    console.log('Service Worker: Notification displayed successfully');
                    // Send message to client about successful notification
                    return self.clients.matchAll();
                })
                .then(clients => {
                    clients.forEach(client => {
                        client.postMessage({
                            type: 'NOTIFICATION_DISPLAYED',
                            data: data
                        });
                    });
                })
                .catch(error => {
                    console.error('Service Worker: Error displaying notification:', error);
                })
        );
    } catch (error) {
        console.error('Service Worker: Error parsing push data:', error);
    }
});

// Notification click event - enhanced with better client handling
self.addEventListener('notificationclick', function(event) {
    console.log('Service Worker: Notification click event', event);
    event.notification.close();
    
    const notificationData = event.notification.data;
    const urlToOpen = notificationData ? notificationData.url : '/';
    
    if (event.action === 'close') {
        // Just close the notification
        return;
    }
    
    // Default action or 'open' action - focus existing tab or open new one
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true })
            .then(function(clientList) {
                console.log('Service Worker: Found', clientList.length, 'clients');
                
                // Check if app is already open
                for (let i = 0; i < clientList.length; i++) {
                    const client = clientList[i];
                    const clientUrl = new URL(client.url);
                    const targetUrl = new URL(urlToOpen, self.location.origin);
                    
                    if (clientUrl.origin === targetUrl.origin) {
                        console.log('Service Worker: Focusing existing client');
                        return client.focus();
                    }
                }
                
                // No existing client found, open new window
                console.log('Service Worker: Opening new window');
                return clients.openWindow(urlToOpen);
            })
            .catch(error => {
                console.error('Service Worker: Error handling notification click:', error);
                return clients.openWindow(urlToOpen);
            })
    );
});

// Background sync event for handling failed operations
self.addEventListener('sync', function(event) {
    console.log('Service Worker: Background sync event', event.tag);
    
    if (event.tag === 'background-sync-subscription') {
        event.waitUntil(
            // Attempt to re-register push subscription
            self.registration.pushManager.getSubscription()
                .then(subscription => {
                    if (!subscription) {
                        console.log('Service Worker: No subscription found during background sync');
                        return;
                    }
                    
                    // Send subscription to server
                    return fetch('/subscribe', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(subscription)
                    });
                })
                .then(response => {
                    if (response && response.ok) {
                        console.log('Service Worker: Background sync successful');
                    }
                })
                .catch(error => {
                    console.error('Service Worker: Background sync failed:', error);
                })
        );
    }
});

// Message event for communication with main thread
self.addEventListener('message', function(event) {
    console.log('Service Worker: Message received:', event.data);
    
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
    
    if (event.data && event.data.type === 'GET_VERSION') {
        event.ports[0].postMessage({ version: CACHE_NAME });
    }
});

// Handle push subscription changes
self.addEventListener('pushsubscriptionchange', function(event) {
    console.log('Service Worker: Push subscription changed');
    
    event.waitUntil(
        self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: event.oldSubscription ? event.oldSubscription.options.applicationServerKey : null
        })
        .then(function(newSubscription) {
            console.log('Service Worker: New subscription created');
            
            // Send new subscription to server
            return fetch('/subscribe', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(newSubscription)
            });
        })
        .catch(function(error) {
            console.error('Service Worker: Error handling subscription change:', error);
        })
    );
});