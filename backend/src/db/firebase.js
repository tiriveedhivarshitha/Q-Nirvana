
const admin = require('firebase-admin');

let serviceAccount;

if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
        serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    } catch (err) {
        throw new Error(`Invalid FIREBASE_SERVICE_ACCOUNT JSON: ${err.message}`);
    }
} else {
    serviceAccount = require('../config/firebase-service-account.json');
}

if (serviceAccount && typeof serviceAccount.private_key === 'string') {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
}

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

module.exports = {
    db,
    admin,
    auth: admin.auth()
};
