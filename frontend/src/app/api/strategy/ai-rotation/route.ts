import { NextResponse } from 'next/server';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000';

export async function GET() {
  try {
    const response = await fetch(`${API_BASE_URL}/api/strategy/ai-rotation`, {
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error(`后端返回 ${response.status}`);
    }

    const result = await response.json();
    if (result.code !== 200 || !result.data) {
      throw new Error(result.message || 'AI轮动策略计算失败');
    }

    const headers = new Headers();
    const serverCost = response.headers.get('X-Server-Cost');
    if (serverCost) {
      headers.set('X-Server-Cost', serverCost);
    }

    return NextResponse.json(result, { headers });
  } catch (error: any) {
    console.error('AI轮动策略接口错误:', error);
    return NextResponse.json(
      { code: 500, message: error.message || '获取AI轮动策略失败', data: null },
      { status: 500 }
    );
  }
}
