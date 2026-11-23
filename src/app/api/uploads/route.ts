import { NextResponse } from 'next/server';
import { saveUploadedFile } from '@/lib/upload-storage';
import { UploadedFile } from '@/lib/types';

// POST /api/uploads - Persist the files of a request made by the page
// ("SDK runs on: browser"), content-addressed like the proxy does, so the job
// can be duplicated later with its files. multipart/form-data: every file part
// is saved under its field name; the answer lists them in the same order.
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const saved: UploadedFile[] = [];
    for (const [field, value] of form.entries()) {
      if (typeof value === 'string') continue;
      const buffer = Buffer.from(await value.arrayBuffer());
      saved.push(saveUploadedFile(buffer, value.name, value.type, field));
    }
    return NextResponse.json({ files: saved });
  } catch (error) {
    console.error('[deapi-tester] POST /api/uploads error:', error);
    return NextResponse.json({ error: 'Failed to store the uploads' }, { status: 500 });
  }
}
