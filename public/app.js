class BusNotificationApp {
    constructor() {
        this.vapidPublicKey = null;
        this.subscription = null;
        this.selectedStop = null;
        this.isMonitoring = false;
        this.statusCheckInterval = null;
        this.deferredPrompt = null;
        this.swRegistration = null;
        this.isVisible = true;
        this.wakeLock = null;
        
        this.init();
    }

    async init() {
        await this.loadVapidKey();
        await this.loadStops();
        this.setupEventListeners();
        this.setupPWAFeatures();
        this.setupVisibilityHandling();
        this.updateUI();
        
        // Register service worker with enhanced features
        if ('serviceWorker' in navigator) {
            try {
                this.swRegistration = await navigator.serviceWorker.register('/sw.js');
                console.log('Service Worker registered:', this.swRegistration);
                
                // Listen for service worker messages
                navigator.serviceWorker.addEventListener('message', (event) => {
                    console.log('Message from SW:', event.data);
                    if (event.data && event.data.type === 'NOTIFICATION_DISPLAYED') {
                        this.handleNotificationDisplayed(event.data.data);
                    }
                });
                
                // Check for updates and auto-update
                this.swRegistration.addEventListener('updatefound', () => {
                    console.log('New service worker version found');
                    const newWorker = this.swRegistration.installing;
                    
                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            // New version available, show update prompt
                            this.showUpdatePrompt();
                        }
                    });
                });
                
                // Listen for controller change (new SW activated)
                navigator.serviceWorker.addEventListener('controllerchange', () => {
                    console.log('Service worker controller changed - reloading');
                    window.location.reload();
                });
                
                // Check for updates every 30 seconds when monitoring
                setInterval(() => {
                    if (this.isMonitoring && this.swRegistration) {
                        this.swRegistration.update();
                    }
                }, 30000);
                
                // Handle subscription changes
                await this.handleExistingSubscription();
                
            } catch (error) {
                console.error('Service Worker registration failed:', error);
                this.updateStatus('Service worker registration failed', 'error');
            }
        }
    }

    async loadVapidKey() {
        try {
            const response = await fetch('/vapid-public-key');
            const data = await response.json();
            this.vapidPublicKey = data.publicKey;
        } catch (error) {
            console.error('Failed to load VAPID key:', error);
            this.updateStatus('Error loading configuration', 'error');
        }
    }

    async loadStops() {
        try {
            const response = await fetch('/api/stops');
            const stops = await response.json();
            
            const select = document.getElementById('stopSelect');
            select.innerHTML = '<option value="">Select a bus stop...</option>';
            
            stops.forEach(stop => {
                const option = document.createElement('option');
                option.value = stop.id;
                option.textContent = stop.name;
                select.appendChild(option);
            });
            
            select.disabled = false;
        } catch (error) {
            console.error('Failed to load stops:', error);
            this.updateStatus('Error loading bus stops', 'error');
        }
    }

    setupEventListeners() {
        const stopSelect = document.getElementById('stopSelect');
        const subscribeBtn = document.getElementById('subscribeBtn');
        const unsubscribeBtn = document.getElementById('unsubscribeBtn');

        stopSelect.addEventListener('change', (e) => {
            this.selectedStop = e.target.value;
            this.updateUI();
        });

        subscribeBtn.addEventListener('click', () => {
            this.subscribe();
        });

        unsubscribeBtn.addEventListener('click', () => {
            this.unsubscribe();
        });
        
        // PWA install button
        const pwaInstallBtn = document.getElementById('pwaInstallBtn');
        if (pwaInstallBtn) {
            pwaInstallBtn.addEventListener('click', () => {
                this.installPWA();
            });
        }
        
        // Handle page visibility changes
        document.addEventListener('visibilitychange', () => {
            this.handleVisibilityChange();
        });
        
        // Handle app coming back from background
        window.addEventListener('focus', () => {
            this.handleAppFocus();
        });
        
        window.addEventListener('blur', () => {
            this.handleAppBlur();
        });
    }

    async subscribe() {
        if (!this.selectedStop) {
            this.updateStatus('Please select a bus stop first', 'error');
            return;
        }

        try {
            // Request notification permission with better UX
            let permission = Notification.permission;
            if (permission === 'default') {
                permission = await Notification.requestPermission();
            }
            
            if (permission !== 'granted') {
                this.updateStatus('Notifications permission denied - please enable in browser settings', 'error');
                this.showBatteryOptimizationNotice();
                return;
            }

            // Get service worker registration
            const registration = this.swRegistration || await navigator.serviceWorker.ready;
            
            // Check if already subscribed
            let existingSubscription = await registration.pushManager.getSubscription();
            
            if (existingSubscription) {
                console.log('Using existing subscription');
                this.subscription = existingSubscription;
            } else {
                // Subscribe to push notifications
                this.subscription = await registration.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: this.urlBase64ToUint8Array(this.vapidPublicKey)
                });
            }

            // Send subscription to server with retry logic
            const subscribeResponse = await this.sendSubscriptionWithRetry(this.subscription);
            if (!subscribeResponse.ok) {
                throw new Error('Failed to register subscription on server');
            }

            // Start monitoring with retry
            const monitorResponse = await this.startMonitoringWithRetry({ stopId: this.selectedStop });
            if (!monitorResponse.ok) {
                throw new Error('Failed to start monitoring on server');
            }

            this.isMonitoring = true;
            this.updateStatus(`Monitoring ${this.getStopName()} for approaching buses`, 'active');
            this.updateUI();
            
            // Start checking server status every 15 seconds
            this.startStatusChecking();
            
            // Request wake lock to prevent the screen from turning off during critical monitoring
            await this.requestWakeLock();
            
            // Store subscription in localStorage for persistence
            localStorage.setItem('bus-notification-subscription', JSON.stringify({
                endpoint: this.subscription.endpoint,
                stopId: this.selectedStop,
                timestamp: Date.now()
            }));

        } catch (error) {
            console.error('Subscription failed:', error);
            this.updateStatus(`Failed to enable notifications: ${error.message}`, 'error');
            
            // Try background sync as fallback
            if ('serviceWorker' in navigator && 'sync' in window.ServiceWorkerRegistration.prototype) {
                const registration = await navigator.serviceWorker.ready;
                await registration.sync.register('background-sync-subscription');
            }
        }
    }

    async unsubscribe() {
        try {
            if (this.subscription) {
                await this.subscription.unsubscribe();
                
                await fetch('/unsubscribe', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(this.subscription)
                });
            }

            await fetch('/stop-monitoring', {
                method: 'POST'
            });

            this.subscription = null;
            this.isMonitoring = false;
            this.updateStatus('Notifications disabled', 'waiting');
            this.updateUI();
            
            // Stop status checking
            this.stopStatusChecking();
            
            // Release wake lock
            await this.releaseWakeLock();
            
            // Clear localStorage
            localStorage.removeItem('bus-notification-subscription');

        } catch (error) {
            console.error('Unsubscribe failed:', error);
            this.updateStatus('Failed to disable notifications', 'error');
        }
    }

    updateUI() {
        const subscribeBtn = document.getElementById('subscribeBtn');
        const unsubscribeBtn = document.getElementById('unsubscribeBtn');
        const stopSelect = document.getElementById('stopSelect');

        if (this.isMonitoring) {
            subscribeBtn.style.display = 'none';
            unsubscribeBtn.style.display = 'block';
            stopSelect.disabled = true;
        } else {
            subscribeBtn.style.display = 'block';
            unsubscribeBtn.style.display = 'none';
            stopSelect.disabled = false;
            subscribeBtn.disabled = !this.selectedStop;
        }

        this.updatePermissionStatus();
    }

    updateStatus(message, type = 'waiting') {
        const statusDiv = document.getElementById('status');
        statusDiv.textContent = message;
        statusDiv.className = `status-${type}`;
    }

    updatePermissionStatus() {
        const permissionDiv = document.getElementById('permissionStatus');
        
        if ('Notification' in window) {
            const permission = Notification.permission;
            switch (permission) {
                case 'granted':
                    permissionDiv.textContent = '✓ Notifications enabled';
                    permissionDiv.style.color = '#4CAF50';
                    break;
                case 'denied':
                    permissionDiv.textContent = '✗ Notifications blocked - please enable in browser settings';
                    permissionDiv.style.color = '#f44336';
                    break;
                default:
                    permissionDiv.textContent = 'Click "Enable Notifications" to allow push notifications';
                    permissionDiv.style.color = '#666';
            }
        } else {
            permissionDiv.textContent = '✗ Notifications not supported in this browser';
            permissionDiv.style.color = '#f44336';
        }
    }

    getStopName() {
        const select = document.getElementById('stopSelect');
        const selectedOption = select.options[select.selectedIndex];
        return selectedOption ? selectedOption.textContent : 'Unknown Stop';
    }

    startStatusChecking() {
        if (this.statusCheckInterval) {
            clearInterval(this.statusCheckInterval);
        }
        
        this.statusCheckInterval = setInterval(async () => {
            await this.checkMonitoringStatus();
        }, 15000); // Check every 15 seconds
    }
    
    stopStatusChecking() {
        if (this.statusCheckInterval) {
            clearInterval(this.statusCheckInterval);
            this.statusCheckInterval = null;
        }
    }
    
    async checkMonitoringStatus() {
        try {
            const response = await fetch('/monitoring-status');
            const status = await response.json();
            
            // If server says monitoring stopped but UI thinks it's still monitoring
            if (!status.monitoring && this.isMonitoring) {
                console.log('Server monitoring stopped - updating UI');
                this.isMonitoring = false;
                this.updateStatus('Bus arrived - monitoring stopped automatically', 'success');
                this.updateUI();
                this.stopStatusChecking();
            }
        } catch (error) {
            console.error('Failed to check monitoring status:', error);
        }
    }

    // PWA Features
    setupPWAFeatures() {
        // Listen for beforeinstallprompt event
        window.addEventListener('beforeinstallprompt', (e) => {
            console.log('beforeinstallprompt triggered');
            e.preventDefault();
            this.deferredPrompt = e;
            this.showPWAInstallPrompt();
        });
        
        // Check if already installed
        if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) {
            console.log('App is running in standalone mode');
            this.hidePWAInstallPrompt();
        } else {
            // Show install prompt for mobile users
            if (this.isMobile()) {
                setTimeout(() => this.showPWAInstallPrompt(), 3000);
            }
        }
    }
    
    showPWAInstallPrompt() {
        const installCard = document.getElementById('pwaInstallCard');
        if (installCard) {
            installCard.style.display = 'block';
        }
    }
    
    hidePWAInstallPrompt() {
        const installCard = document.getElementById('pwaInstallCard');
        if (installCard) {
            installCard.style.display = 'none';
        }
    }
    
    showBatteryOptimizationNotice() {
        if (this.isAndroid()) {
            const batteryCard = document.getElementById('batteryOptimizationCard');
            if (batteryCard) {
                batteryCard.style.display = 'block';
            }
        }
    }
    
    async installPWA() {
        if (!this.deferredPrompt) {
            // Fallback: show manual installation instructions
            alert('To install:\n\n• Chrome: Menu → Add to Home screen\n• Safari: Share button → Add to Home Screen');
            return;
        }
        
        try {
            await this.deferredPrompt.prompt();
            const { outcome } = await this.deferredPrompt.userChoice;
            console.log(`User response to the install prompt: ${outcome}`);
            
            if (outcome === 'accepted') {
                this.hidePWAInstallPrompt();
            }
            
            this.deferredPrompt = null;
        } catch (error) {
            console.error('Error installing PWA:', error);
        }
    }
    
    // Utility functions
    isMobile() {
        return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    }
    
    isAndroid() {
        return /Android/i.test(navigator.userAgent);
    }
    
    // Visibility and background handling
    setupVisibilityHandling() {
        this.isVisible = !document.hidden;
    }
    
    handleVisibilityChange() {
        this.isVisible = !document.hidden;
        console.log('Visibility changed:', this.isVisible ? 'visible' : 'hidden');
        
        if (this.isVisible && this.isMonitoring) {
            // App became visible, check status
            this.checkMonitoringStatus();
        }
    }
    
    handleAppFocus() {
        console.log('App gained focus');
        if (this.isMonitoring) {
            this.checkMonitoringStatus();
        }
    }
    
    handleAppBlur() {
        console.log('App lost focus');
    }
    
    async requestWakeLock() {
        if ('wakeLock' in navigator && this.isMonitoring) {
            try {
                this.wakeLock = await navigator.wakeLock.request('screen');
                console.log('Wake lock acquired');
                
                this.wakeLock.addEventListener('release', () => {
                    console.log('Wake lock released');
                });
            } catch (error) {
                console.error('Could not acquire wake lock:', error);
            }
        }
    }
    
    async releaseWakeLock() {
        if (this.wakeLock) {
            await this.wakeLock.release();
            this.wakeLock = null;
            console.log('Wake lock released manually');
        }
    }
    
    // Enhanced server communication with retry logic
    async sendSubscriptionWithRetry(subscription, maxRetries = 3) {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const response = await fetch('/subscribe', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(subscription)
                });
                
                if (response.ok) {
                    return response;
                }
                
                if (attempt === maxRetries) {
                    throw new Error(`Failed after ${maxRetries} attempts`);
                }
                
                console.log(`Subscription attempt ${attempt} failed, retrying...`);
                await this.delay(1000 * attempt); // Exponential backoff
            } catch (error) {
                if (attempt === maxRetries) {
                    throw error;
                }
                console.log(`Subscription attempt ${attempt} failed:`, error.message);
                await this.delay(1000 * attempt);
            }
        }
    }
    
    async startMonitoringWithRetry(data, maxRetries = 3) {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const response = await fetch('/start-monitoring', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(data)
                });
                
                if (response.ok) {
                    return response;
                }
                
                if (attempt === maxRetries) {
                    throw new Error(`Failed after ${maxRetries} attempts`);
                }
                
                console.log(`Monitoring start attempt ${attempt} failed, retrying...`);
                await this.delay(1000 * attempt);
            } catch (error) {
                if (attempt === maxRetries) {
                    throw error;
                }
                console.log(`Monitoring start attempt ${attempt} failed:`, error.message);
                await this.delay(1000 * attempt);
            }
        }
    }
    
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    
    async handleExistingSubscription() {
        // Check for existing subscription in localStorage
        const savedSubscription = localStorage.getItem('bus-notification-subscription');
        if (savedSubscription) {
            try {
                const data = JSON.parse(savedSubscription);
                const age = Date.now() - data.timestamp;
                
                // If subscription is less than 24 hours old, try to restore it
                if (age < 24 * 60 * 60 * 1000) {
                    const registration = await navigator.serviceWorker.ready;
                    const subscription = await registration.pushManager.getSubscription();
                    
                    if (subscription && subscription.endpoint === data.endpoint) {
                        console.log('Restored existing subscription');
                        this.subscription = subscription;
                        this.selectedStop = data.stopId;
                        
                        // Update UI
                        const stopSelect = document.getElementById('stopSelect');
                        if (stopSelect) {
                            stopSelect.value = this.selectedStop;
                        }
                    }
                }
            } catch (error) {
                console.error('Error restoring subscription:', error);
                localStorage.removeItem('bus-notification-subscription');
            }
        }
    }
    
    handleNotificationDisplayed(data) {
        console.log('Notification was displayed:', data);
        // Could show in-app indication that notification was sent
    }
    
    showUpdatePrompt() {
        const updatePrompt = document.createElement('div');
        updatePrompt.className = 'update-prompt';
        updatePrompt.innerHTML = `
            <div class="update-content">
                <h4>🔄 New version available!</h4>
                <p>An update is ready to install. Click to refresh and get the latest features.</p>
                <button onclick="this.parentElement.parentElement.remove(); window.location.reload();">Update Now</button>
                <button onclick="this.parentElement.parentElement.remove();">Later</button>
            </div>
        `;
        document.body.appendChild(updatePrompt);
    }
    
    urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding)
            .replace(/-/g, '+')
            .replace(/_/g, '/');

        const rawData = window.atob(base64);
        const outputArray = new Uint8Array(rawData.length);

        for (let i = 0; i < rawData.length; ++i) {
            outputArray[i] = rawData.charCodeAt(i);
        }
        return outputArray;
    }
}

// Initialize app when page loads
document.addEventListener('DOMContentLoaded', () => {
    new BusNotificationApp();
});