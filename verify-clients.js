// Quick script to check if clients exist in Firestore
// Run with: node verify-clients.js

const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

// Initialize Firebase Admin
const serviceAccountPath = path.join(__dirname, 'serviceAccountKey.json');

if (!fs.existsSync(serviceAccountPath)) {
  console.error('❌ serviceAccountKey.json not found!');
  console.log('Please download it from Firebase Console > Project Settings > Service Accounts');
  process.exit(1);
}

const serviceAccount = require(serviceAccountPath);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

async function checkClients() {
  try {
    console.log('🔍 Checking clients collection...\n');

    const clientsSnapshot = await db.collection('clients').get();

    console.log(`📊 Total clients in database: ${clientsSnapshot.size}`);

    if (clientsSnapshot.empty) {
      console.log('\n⚠️  No clients found in database!');
      console.log('\n💡 To test the client search:');
      console.log('1. Go to the create task page');
      console.log('2. Create a new task with client information');
      console.log('3. The client will be automatically added to the clients collection');
      console.log('4. Then create another task and search for the first client');
    } else {
      console.log('\n✅ Clients found:\n');
      clientsSnapshot.docs.forEach((doc, index) => {
        const client = doc.data();
        console.log(`${index + 1}. ${client.name}`);
        console.log(`   📱 Phone: ${client.phone}`);
        console.log(`   📧 Email: ${client.email || 'N/A'}`);
        console.log(`   📋 Total Tasks: ${client.totalTasks || 0}`);
        console.log(`   💰 Total Spent: ${client.totalSpent || 0} ج.م`);
        console.log('');
      });
    }

  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    process.exit(0);
  }
}

checkClients();
