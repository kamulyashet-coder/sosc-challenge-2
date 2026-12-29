 1.Tool and model:
I used **OpenCode in the terminal** with DeepSeek to build my GitHub Good First Issue Checker.
Model: DeepSeek-V4.1-Flash
Hugging Face link:https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash

2.The prompt that helped most
This was my prompt given to DeepSeek:
    i am a beginner and i want to build a github good first issue checker.sow wheather its likely available or already claimed maintainer runs the project and tools used css,javascript html and easy user friendly i call a issue taken when other name comes on it it becomes inactive when nobody responds on it it is inactive when nobody responds for 3 days start building
This prompt helped me because I explained what I wanted the project to do and which technologies should be used to build it.

3.When the AI was wrong
I tested my GitHub Good First Issue Checker using a real GitHub issue. On GitHub, I saw two linked pull requests (#2607 and #12283), and one person had been assigned to the issue in 2020.
But my helper did not show the linked pull requests. The main result said **Already taken**, but the Activity section said **Active** because of a recent comment.
So I understood that my checker needs better checking rules for linked pull requests and old assignments.

4.A decision I made
I decided that an issue is taken when another person's name appears under the assignee. I also chose to mark an issue as inactive when nobody responds for 3 days. I made these rules to help beginners easily identify issues they can work on.