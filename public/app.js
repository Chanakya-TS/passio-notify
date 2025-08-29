class BusNotificationApp {
    constructor() {
        this.vapidPublicKey = null;
        this.subscription = null;
        this.selectedStop = null;
        this.isMonitoring = false;
        this.statusCheckInterval = null;
        
        this.init();
    }

    async init() {
        await this.loadVapidKey();
        await this.loadStops();
        this.setupEventListeners();
        this.updateUI();
        
        // Register service worker
        if ('serviceWorker' in navigator) {
            try {
                const registration = await navigator.serviceWorker.register('/sw.js');
                console.log('Service Worker registered:', registration);
            } catch (error) {
                console.error('Service Worker registration failed:', error);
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
    }

    async subscribe() {
        if (!this.selectedStop) {
            this.updateStatus('Please select a bus stop first', 'error');
            return;
        }

        try {
            // Request notification permission
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                this.updateStatus('Notifications permission denied', 'error');
                return;
            }

            // Get service worker registration
            const registration = await navigator.serviceWorker.ready;
            
            // Subscribe to push notifications
            this.subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: this.urlBase64ToUint8Array(this.vapidPublicKey)
            });

            // Send subscription to server
            await fetch('/subscribe', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(this.subscription)
            });

            // Start monitoring
            await fetch('/start-monitoring', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ stopId: this.selectedStop })
            });

            this.isMonitoring = true;
            this.updateStatus(`Monitoring ${this.getStopName()} for approaching buses`, 'active');
            this.updateUI();
            
            // Start checking server status every 15 seconds
            this.startStatusChecking();

        } catch (error) {
            console.error('Subscription failed:', error);
            this.updateStatus('Failed to enable notifications', 'error');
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