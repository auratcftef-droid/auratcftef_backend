const cloudinary = require('cloudinary').v2;
require('dotenv').config({ path: '.env.local' });

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

async function checkCloudinary() {
    try {
        console.log(`Checking Cloudinary for cloud: ${process.env.CLOUDINARY_CLOUD_NAME}...`);
        const result = await cloudinary.search
            .expression('resource_type:image OR resource_type:video OR resource_type:raw')
            .max_results(5)
            .execute();

        if (result.resources && result.resources.length > 0) {
            console.log(`✅ SUCCESS: Found ${result.total_count} files stored in Cloudinary!`);
            console.log('Sample files:');
            result.resources.forEach(r => {
                console.log(` - ${r.public_id} (${r.format}, ${r.bytes} bytes)`);
            });
            console.log('\nCONCLUSION: Your data was NOT lost. Cloudinary is an independent external storage.');
        } else {
            console.log('❌ No files found in Cloudinary. The storage appears empty.');
        }
    } catch (error) {
        console.error('Error connecting to Cloudinary:', error.message);
    }
}

checkCloudinary();
