import { Module } from '@nestjs/common';
import { AuthController, UsersController } from './users.controller';
import { LoginTicketsService } from './login-tickets.service';
import { UsersService } from './users.service';

@Module({
  controllers: [AuthController, UsersController],
  providers: [UsersService, LoginTicketsService],
  exports: [UsersService, LoginTicketsService],
})
export class UsersModule {}
