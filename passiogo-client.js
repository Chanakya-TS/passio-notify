const { spawn } = require('child_process');

class PassioGoClient {
    constructor(systemId) {
        this.systemId = systemId;
        this.pythonPath = 'python'; // or 'python3' depending on your system
    }

    async runPythonScript(script) {
        return new Promise((resolve, reject) => {
            const python = spawn(this.pythonPath, ['-c', script]);
            let output = '';
            let error = '';

            python.stdout.on('data', (data) => {
                output += data.toString();
            });

            python.stderr.on('data', (data) => {
                error += data.toString();
            });

            python.on('close', (code) => {
                if (code === 0) {
                    try {
                        resolve(JSON.parse(output));
                    } catch (e) {
                        resolve(output);
                    }
                } else {
                    reject(new Error(`Python script failed: ${error}`));
                }
            });
        });
    }

    async getStops() {
        // Return the specific Lark Tuscaloosa route stops
        // Since we can't run Python on Railway, hardcode the two main stops
        return [
            {
                id: '4830',
                name: 'Lloyd Hall (Northbound)',
                lat: 33.210568962,
                lng: -87.544278291
            },
            {
                id: '12918',
                name: 'Lark Tuscaloosa',
                lat: 33.200794304,
                lng: -87.52141759
            }
        ];
    }

    async getVehicles() {
        try {
            // Use the direct PassioGO API endpoint
            const fetch = (await import('node-fetch')).default;
            const response = await fetch(`https://passiogo.com/mapGetData.php?bus=1&busId=3913&deviceId=98370239`);
            const data = await response.json();
            
            if (data && data.theBus && data.theBus.latitude && data.theBus.longitude) {
                const bus = data.theBus;
                return [{
                    id: bus.id,
                    name: bus.name,
                    route: bus.routeName,
                    lat: parseFloat(bus.latitude),
                    lng: parseFloat(bus.longitude),
                    speed: parseFloat(bus.speed) || 0,
                    heading: 0, // Not provided in this API
                    outOfService: false
                }];
            }
            
            return [];
        } catch (error) {
            console.error('Failed to get vehicle data from direct API:', error);
            
            // Fallback to Python script
            const script = `
import json
try:
    import passiogo
    system = passiogo.getSystemFromID(${this.systemId})
    if system:
        vehicles = system.getVehicles()
        vehicle_data = []
        for vehicle in vehicles:
            # Get latitude and longitude, handle None values
            lat = getattr(vehicle, 'latitude', None)
            lng = getattr(vehicle, 'longitude', None)
            
            # Convert None to 0 for easier handling
            lat = lat if lat is not None else 0
            lng = lng if lng is not None else 0
            
            vehicle_data.append({
                'id': vehicle.id,
                'route': getattr(vehicle, 'routeName', 'Unknown'),
                'lat': lat,
                'lng': lng,
                'speed': getattr(vehicle, 'speed', 0),
                'heading': getattr(vehicle, 'calculatedCourse', 0),
                'outOfService': getattr(vehicle, 'outOfService', False)
            })
        print(json.dumps(vehicle_data))
    else:
        print(json.dumps([]))
except Exception as e:
    print(json.dumps({'error': str(e)}))
            `;

            try {
                return await this.runPythonScript(script);
            } catch (pythonError) {
                console.error('Python fallback also failed:', pythonError);
                return [];
            }
        }
    }

    calculateDistance(lat1, lng1, lat2, lng2) {
        const R = 6371e3; // Earth's radius in meters
        const φ1 = lat1 * Math.PI / 180;
        const φ2 = lat2 * Math.PI / 180;
        const Δφ = (lat2 - lat1) * Math.PI / 180;
        const Δλ = (lng2 - lng1) * Math.PI / 180;

        const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
                Math.cos(φ1) * Math.cos(φ2) *
                Math.sin(Δλ/2) * Math.sin(Δλ/2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

        return R * c; // Distance in meters
    }

    async findNearbyVehicles(stopLat, stopLng, maxDistance = 1000) {
        const vehicles = await this.getVehicles();
        const nearby = [];

        for (const vehicle of vehicles) {
            const distance = this.calculateDistance(
                stopLat, stopLng,
                vehicle.lat, vehicle.lng
            );

            if (distance <= maxDistance) {
                nearby.push({
                    ...vehicle,
                    distanceToStop: distance,
                    estimatedArrival: this.estimateArrival(distance, vehicle.speed)
                });
            }
        }

        return nearby.sort((a, b) => a.distanceToStop - b.distanceToStop);
    }

    estimateArrival(distance, speed) {
        if (speed === 0) speed = 25; // Assume average speed if not available
        const timeInSeconds = (distance / 1000) / (speed / 3600); // Convert to hours then seconds
        return Math.round(timeInSeconds / 60); // Return minutes
    }
}

module.exports = PassioGoClient;