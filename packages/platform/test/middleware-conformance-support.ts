import { Controller, Get, Module } from '@nestjs/common';

@Controller('hello')
class HelloController {
  @Get()
  greeting(): string {
    return 'Hello world!';
  }
}

/** Stand-in for the hello-world app module of the Nest integration suite. */
@Module({ controllers: [HelloController] })
export class AppModule {}
