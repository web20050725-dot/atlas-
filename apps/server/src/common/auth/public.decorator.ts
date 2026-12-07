import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'atlas:isPublic';

/** 显式声明公开接口；未标注的接口默认必须登录。 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
